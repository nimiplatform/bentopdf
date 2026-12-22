import type {
  NimiAppScope,
  NimiScopeChangeReason,
} from '@nimiplatform/app-shell';
import { isNimiStorageNotFoundError } from '@nimiplatform/sdk/app';
import type { NimiJsonValue } from '@nimiplatform/sdk/contracts';
import { isTransientScopeLoss, type PdfAiTaskMode } from './runtime-bridge.js';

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

export type StorageSyncMode = 'local' | 'connected' | 'retained';

export interface NotesStoreSnapshot {
  readonly mode: StorageSyncMode;
  readonly viewKey: string | null;
  readonly notes: readonly PdfAnalysisNote[];
  readonly lastSyncError: string | null;
}

export interface SetScopeOptions {
  readonly retained?: boolean;
  readonly reason?: NimiScopeChangeReason;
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
 * Manages BentoPDF AI analysis notes with strict isolation between local browser
 * drafts and authenticated Nimi PC Runtime managed storage (`scope.client.storage`).
 *
 * - Local drafts never silently merge into an authenticated Nimi PC account.
 * - Transient disconnects preserve retained in-memory notes and local drafts;
 *   only explicit sign-out, revocation, or account switch clears private Nimi PC
 *   in-memory caches.
 * - Never claims a note is saved to Nimi PC without confirmed `writeJson`.
 */
export class PdfNotesStore {
  private scope: NimiAppScope | null = null;
  private viewKey: string | null = null;
  private authenticatedNotes: PdfAnalysisNote[] = [];
  private guestNotes: PdfAnalysisNote[] = readGuestNotesFromLocalStorage();
  private lastSyncError: string | null = null;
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

  hasLiveScope(): boolean {
    return this.scope !== null && !this.scope.signal.aborted;
  }

  isRetainedAccount(): boolean {
    return !this.hasLiveScope() && this.viewKey !== null;
  }

  getSnapshot(): NotesStoreSnapshot {
    const connected = this.hasLiveScope();
    if (connected) {
      return {
        mode: 'connected',
        viewKey: this.viewKey,
        notes: [...this.authenticatedNotes],
        lastSyncError: this.lastSyncError,
      };
    }
    if (this.viewKey !== null) {
      return {
        mode: 'retained',
        viewKey: this.viewKey,
        notes: [...this.authenticatedNotes],
        lastSyncError: this.lastSyncError,
      };
    }
    return {
      mode: 'local',
      viewKey: null,
      notes: [...this.guestNotes],
      lastSyncError: this.lastSyncError,
    };
  }

  /**
   * Synchronizes store state with the active Nimi scope.
   *
   * - Transient disconnects (`retained: true` or `reason: 'transient-disconnect'`)
   *   detach the dead scope handle WITHOUT wiping retained notes or local drafts.
   * - Explicit sign-out, revocation, or manual disconnect clears private Nimi PC
   *   in-memory caches while keeping local drafts intact.
   */
  async setScope(
    nextScope: NimiAppScope | null,
    nextViewKey: string | null,
    options?: SetScopeOptions
  ): Promise<void> {
    if (!nextScope || nextScope.signal.aborted) {
      if (isTransientScopeLoss(options)) {
        const stableTransientKey = nextViewKey?.trim() || null;
        if (
          this.viewKey !== null &&
          stableTransientKey !== null &&
          this.viewKey !== stableTransientKey
        ) {
          this.resetAuthenticatedState();
          this.viewKey = stableTransientKey;
        } else if (this.viewKey === null && stableTransientKey !== null) {
          this.viewKey = stableTransientKey;
        }
        this.scope = null;
        this.emit();
        return;
      }
      this.resetAuthenticatedState();
      this.guestNotes = readGuestNotesFromLocalStorage();
      this.emit();
      return;
    }

    // NEVER use ephemeral nextScope.viewKey (connectionKey) as persistent account identity.
    const resolvedViewKey = nextViewKey?.trim() || null;
    if (resolvedViewKey === null) {
      this.resetAuthenticatedState();
      this.guestNotes = readGuestNotesFromLocalStorage();
      this.emit();
      return;
    }

    const switchingAccount =
      this.viewKey !== null && this.viewKey !== resolvedViewKey;
    if (switchingAccount) {
      this.resetAuthenticatedState();
    }

    this.scope = nextScope;
    this.viewKey = resolvedViewKey;
    this.lastSyncError = null;
    this.guestNotes = readGuestNotesFromLocalStorage();
    if (switchingAccount) {
      this.emit();
    }

    try {
      const doc = await nextScope.client.storage.readJson(
        NIMI_NOTES_STORAGE_PATH
      );
      if (this.scope !== nextScope || nextScope.signal.aborted) return;
      this.authenticatedNotes = parseEnvelope(doc.value);
    } catch (error) {
      if (this.scope !== nextScope || nextScope.signal.aborted) return;
      if (isNimiStorageNotFoundError(error)) {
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

  private resetAuthenticatedState(): void {
    this.scope = null;
    this.viewKey = null;
    this.authenticatedNotes = [];
    this.lastSyncError = null;
  }

  /** Immediately clears authenticated in-memory notes (called on explicit sign-out/revocation). */
  purgeAuthenticatedCache(): void {
    this.resetAuthenticatedState();
    this.emit();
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
    readonly savedTo: 'local' | 'connected';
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
      const activeScope = this.scope;
      const nextNotes = trimNotesToBudget([
        note,
        ...this.authenticatedNotes.filter((item) => item.id !== note.id),
      ]);
      await this.writeAuthenticatedNotes(activeScope, nextNotes);
      if (this.scope !== activeScope || activeScope.signal.aborted) {
        return { savedTo: 'connected', note };
      }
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
    return { savedTo: 'local', note };
  }

  async deleteNote(noteId: string): Promise<void> {
    if (this.scope && !this.scope.signal.aborted) {
      const activeScope = this.scope;
      const nextNotes = this.authenticatedNotes.filter(
        (item) => item.id !== noteId
      );
      if (nextNotes.length === 0) {
        try {
          await activeScope.client.storage.removeJson(NIMI_NOTES_STORAGE_PATH);
        } catch (error) {
          if (!isNimiStorageNotFoundError(error)) {
            throw error;
          }
        }
      } else {
        await this.writeAuthenticatedNotes(activeScope, nextNotes);
      }
      if (this.scope !== activeScope || activeScope.signal.aborted) {
        return;
      }
      this.authenticatedNotes = nextNotes;
      this.lastSyncError = null;
      this.emit();
      return;
    }

    if (this.viewKey !== null) {
      return;
    }

    this.guestNotes = this.guestNotes.filter((item) => item.id !== noteId);
    writeGuestNotesToLocalStorage(this.guestNotes);
    this.emit();
  }

  /** Explicitly clears local browser drafts if requested programmatically. */
  clearLocalDrafts(): void {
    this.guestNotes = [];
    clearGuestNotesFromLocalStorage();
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
