import type { NimiAppScope } from '@nimiplatform/app-shell';
import type { NimiJsonValue } from '@nimiplatform/sdk/contracts';
import type { PdfAiTaskMode } from './runtime-bridge.js';

export const NIMI_NOTES_STORAGE_PATH = 'bentopdf/ai-notes-v1.json';
export const GUEST_NOTES_STORAGE_KEY = 'bentopdf:guest:ai-notes';
const MAX_JSON_DOC_BYTES = 240 * 1024; // Stay safely under Nimi's 256 KiB JSON doc limit.
const MAX_NOTE_CONTENT_CHARS = 40_000;
const MAX_STORED_NOTES = 40;

export interface PdfAnalysisNote {
  readonly id: string;
  readonly fileName: string;
  readonly pageCount: number;
  readonly mode: PdfAiTaskMode;
  readonly title: string;
  readonly content: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly modelName?: string;
}

interface NotesEnvelope {
  readonly format: 'bentopdf.ai-notes/v1';
  readonly updatedAt: string;
  readonly notes: PdfAnalysisNote[];
}

export type StorageSyncMode = 'guest' | 'connected';

export interface NotesStoreSnapshot {
  readonly mode: StorageSyncMode;
  readonly viewKey: string | null;
  readonly notes: readonly PdfAnalysisNote[];
  readonly pendingGuestNotesCount: number;
  readonly lastSyncError: string | null;
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const record = error as {
    code?: unknown;
    reasonCode?: unknown;
    status?: unknown;
    message?: unknown;
  };
  const combined =
    `${String(record.code ?? '')} ${String(record.reasonCode ?? '')} ${String(record.message ?? '')}`.toLowerCase();
  return (
    record.status === 404 ||
    combined.includes('not-found') ||
    combined.includes('not_found') ||
    combined.includes('not found') ||
    combined.includes('enoent') ||
    combined.includes('missing')
  );
}

function sanitizeNote(raw: unknown): PdfAnalysisNote | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  if (
    typeof item.id !== 'string' ||
    typeof item.fileName !== 'string' ||
    typeof item.title !== 'string' ||
    typeof item.content !== 'string'
  ) {
    return null;
  }
  const mode =
    item.mode === 'summarize' ||
    item.mode === 'extract' ||
    item.mode === 'translate' ||
    item.mode === 'qa'
      ? item.mode
      : 'summarize';
  return {
    id: item.id,
    fileName: item.fileName.slice(0, 240),
    pageCount:
      typeof item.pageCount === 'number' && Number.isFinite(item.pageCount)
        ? Math.max(1, Math.floor(item.pageCount))
        : 1,
    mode,
    title: item.title.slice(0, 180),
    content: item.content.slice(0, MAX_NOTE_CONTENT_CHARS),
    createdAt:
      typeof item.createdAt === 'string'
        ? item.createdAt
        : new Date().toISOString(),
    updatedAt:
      typeof item.updatedAt === 'string'
        ? item.updatedAt
        : new Date().toISOString(),
    ...(typeof item.modelName === 'string' && item.modelName
      ? { modelName: item.modelName.slice(0, 120) }
      : {}),
  };
}

function parseEnvelope(raw: unknown): PdfAnalysisNote[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as { notes?: unknown };
  if (!Array.isArray(obj.notes)) return [];
  const notes: PdfAnalysisNote[] = [];
  for (const item of obj.notes) {
    const clean = sanitizeNote(item);
    if (clean) notes.push(clean);
  }
  return notes.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

function trimNotesToBudget(
  notes: readonly PdfAnalysisNote[]
): PdfAnalysisNote[] {
  const sorted = [...notes]
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_STORED_NOTES);

  const encoder = new TextEncoder();
  while (sorted.length > 0) {
    const envelope: NotesEnvelope = {
      format: 'bentopdf.ai-notes/v1',
      updatedAt: new Date().toISOString(),
      notes: sorted,
    };
    const byteLength = encoder.encode(JSON.stringify(envelope)).byteLength;
    if (byteLength <= MAX_JSON_DOC_BYTES) {
      return sorted;
    }
    sorted.pop();
  }
  return [];
}

function readGuestNotesFromLocalStorage(): PdfAnalysisNote[] {
  try {
    const raw = window.localStorage.getItem(GUEST_NOTES_STORAGE_KEY);
    if (!raw) return [];
    return parseEnvelope(JSON.parse(raw));
  } catch {
    return [];
  }
}

function writeGuestNotesToLocalStorage(
  notes: readonly PdfAnalysisNote[]
): void {
  try {
    const trimmed = trimNotesToBudget(notes);
    if (trimmed.length === 0) {
      window.localStorage.removeItem(GUEST_NOTES_STORAGE_KEY);
      return;
    }
    const envelope: NotesEnvelope = {
      format: 'bentopdf.ai-notes/v1',
      updatedAt: new Date().toISOString(),
      notes: trimmed,
    };
    window.localStorage.setItem(
      GUEST_NOTES_STORAGE_KEY,
      JSON.stringify(envelope)
    );
  } catch {
    // Ignore quota errors in restricted storage modes.
  }
}

function clearGuestNotesFromLocalStorage(): void {
  try {
    window.localStorage.removeItem(GUEST_NOTES_STORAGE_KEY);
  } catch {
    // Ignore storage access errors.
  }
}

/**
 * Manages BentoPDF AI analysis notes with strict isolation between Guest local
 * drafts and authenticated Nimi PC Runtime managed storage (`scope.client.storage`).
 *
 * - Guest drafts never silently merge into an authenticated Nimi PC account.
 * - Sign-out, revocation, or account switch immediately clears authenticated
 *   in-memory state.
 * - Never claims a note is saved to Nimi PC without confirmed `writeJson`.
 */
export class PdfNotesStore {
  private scope: NimiAppScope | null = null;
  private viewKey: string | null = null;
  private authenticatedNotes: PdfAnalysisNote[] = [];
  private guestNotes: PdfAnalysisNote[] = readGuestNotesFromLocalStorage();
  private lastSyncError: string | null = null;
  private guestImportDismissedForViewKey: string | null = null;
  private readonly listeners = new Set<() => void>();

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Isolate subscriber errors.
      }
    }
  }

  getSnapshot(): NotesStoreSnapshot {
    const connected = this.scope !== null && !this.scope.signal.aborted;
    const pendingGuestNotesCount =
      connected && this.guestImportDismissedForViewKey !== this.viewKey
        ? this.guestNotes.length
        : 0;
    return {
      mode: connected ? 'connected' : 'guest',
      viewKey: connected ? this.viewKey : null,
      notes: connected ? [...this.authenticatedNotes] : [...this.guestNotes],
      pendingGuestNotesCount,
      lastSyncError: this.lastSyncError,
    };
  }

  /**
   * Synchronizes store state with the active Nimi scope.
   * Passing `null` (sign-out / disconnect / revocation) immediately clears
   * authenticated in-memory caches while keeping guest drafts isolated.
   */
  async setScope(
    nextScope: NimiAppScope | null,
    nextViewKey: string | null
  ): Promise<void> {
    if (!nextScope || nextScope.signal.aborted) {
      this.purgeAuthenticatedCache();
      this.guestNotes = readGuestNotesFromLocalStorage();
      this.emit();
      return;
    }

    const switchingAccount =
      this.viewKey !== null &&
      nextViewKey !== null &&
      this.viewKey !== nextViewKey;
    if (switchingAccount) {
      this.purgeAuthenticatedCache();
    }

    this.scope = nextScope;
    this.viewKey = nextViewKey ?? nextScope.viewKey;
    this.lastSyncError = null;
    this.guestNotes = readGuestNotesFromLocalStorage();

    try {
      const doc = await nextScope.client.storage.readJson(
        NIMI_NOTES_STORAGE_PATH
      );
      if (this.scope !== nextScope || nextScope.signal.aborted) return;
      this.authenticatedNotes = parseEnvelope(doc.value);
    } catch (error) {
      if (this.scope !== nextScope || nextScope.signal.aborted) return;
      if (isNotFoundError(error)) {
        this.authenticatedNotes = [];
      } else {
        this.lastSyncError =
          error instanceof Error
            ? error.message
            : 'Failed to load notes from Nimi PC storage.';
      }
    }
    this.emit();
  }

  /** Immediately clears authenticated in-memory notes (called on sign-out/revocation). */
  purgeAuthenticatedCache(): void {
    this.scope = null;
    this.viewKey = null;
    this.authenticatedNotes = [];
    this.lastSyncError = null;
    this.guestImportDismissedForViewKey = null;
  }

  async saveNote(input: {
    readonly id?: string;
    readonly fileName: string;
    readonly pageCount: number;
    readonly mode: PdfAiTaskMode;
    readonly title: string;
    readonly content: string;
    readonly modelName?: string;
  }): Promise<{
    readonly savedTo: StorageSyncMode;
    readonly note: PdfAnalysisNote;
  }> {
    const now = new Date().toISOString();
    const id =
      input.id ??
      (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `note-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`);

    const note: PdfAnalysisNote = {
      id,
      fileName: input.fileName.slice(0, 240),
      pageCount: Math.max(1, Math.floor(input.pageCount)),
      mode: input.mode,
      title: input.title.slice(0, 180),
      content: input.content.slice(0, MAX_NOTE_CONTENT_CHARS),
      createdAt: now,
      updatedAt: now,
      ...(input.modelName ? { modelName: input.modelName.slice(0, 120) } : {}),
    };

    if (this.scope && !this.scope.signal.aborted) {
      const nextNotes = trimNotesToBudget([
        note,
        ...this.authenticatedNotes.filter((item) => item.id !== note.id),
      ]);
      await this.writeAuthenticatedNotes(this.scope, nextNotes);
      this.authenticatedNotes = nextNotes;
      this.lastSyncError = null;
      this.emit();
      return { savedTo: 'connected', note };
    }

    const nextGuest = trimNotesToBudget([
      note,
      ...this.guestNotes.filter((item) => item.id !== note.id),
    ]);
    this.guestNotes = nextGuest;
    writeGuestNotesToLocalStorage(nextGuest);
    this.emit();
    return { savedTo: 'guest', note };
  }

  async deleteNote(noteId: string): Promise<void> {
    if (this.scope && !this.scope.signal.aborted) {
      const nextNotes = this.authenticatedNotes.filter(
        (item) => item.id !== noteId
      );
      if (nextNotes.length === 0) {
        await this.scope.client.storage.removeJson(NIMI_NOTES_STORAGE_PATH);
      } else {
        await this.writeAuthenticatedNotes(this.scope, nextNotes);
      }
      this.authenticatedNotes = nextNotes;
      this.lastSyncError = null;
      this.emit();
      return;
    }

    this.guestNotes = this.guestNotes.filter((item) => item.id !== noteId);
    writeGuestNotesToLocalStorage(this.guestNotes);
    this.emit();
  }

  /** Explicitly imports isolated guest drafts into the connected Nimi PC account. */
  async importGuestNotesToConnectedAccount(): Promise<number> {
    if (!this.scope || this.scope.signal.aborted) {
      throw new Error('Cannot import guest notes while disconnected.');
    }
    const pending = [...this.guestNotes];
    if (pending.length === 0) return 0;

    const existingIds = new Set(this.authenticatedNotes.map((item) => item.id));
    const merged = trimNotesToBudget([
      ...this.authenticatedNotes,
      ...pending.filter((item) => !existingIds.has(item.id)),
    ]);
    await this.writeAuthenticatedNotes(this.scope, merged);
    this.authenticatedNotes = merged;
    this.guestNotes = [];
    clearGuestNotesFromLocalStorage();
    this.guestImportDismissedForViewKey = this.viewKey;
    this.lastSyncError = null;
    this.emit();
    return pending.length;
  }

  /** Explicitly discards isolated guest drafts without importing them. */
  discardGuestNotes(): void {
    this.guestNotes = [];
    clearGuestNotesFromLocalStorage();
    this.guestImportDismissedForViewKey = this.viewKey;
    this.emit();
  }

  private async writeAuthenticatedNotes(
    scope: NimiAppScope,
    notes: readonly PdfAnalysisNote[]
  ): Promise<void> {
    const envelope: NotesEnvelope = {
      format: 'bentopdf.ai-notes/v1',
      updatedAt: new Date().toISOString(),
      notes: [...notes],
    };
    await scope.client.storage.writeJson(
      NIMI_NOTES_STORAGE_PATH,
      envelope as unknown as NimiJsonValue
    );
  }
}
