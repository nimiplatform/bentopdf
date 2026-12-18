import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  NIMI_CONNECTION_REQUIRED_REASON_CODE,
  type NimiAppScope,
  type NimiRequireRuntimeResult,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import type {
  NimiDocumentOcr,
  NimiLocalAppScenarioJobEvent,
  NimiLocalAppTextTurnEvent,
} from '@nimiplatform/sdk/app';

import { NimiAiAssistantController } from '../nimi/ai-assistant-view.js';
import {
  GUEST_NOTES_STORAGE_KEY,
  NIMI_NOTES_STORAGE_PATH,
  PdfNotesStore,
} from '../nimi/notes-storage.js';
import { parsePageRange } from '../nimi/pdf-extractor.js';
import {
  abortAllActiveNimiCalls,
  buildPdfAiMessages,
  observeNimiShellPassive,
  reconstructOcrText,
  runNimiDocumentOcr,
  setRequireRuntimeOverride,
  streamPdfAiAction,
} from '../nimi/runtime-bridge.js';

function createMockShellElement(): NimiShellElement & {
  openCenterMock: ReturnType<typeof vi.fn>;
} {
  const el = document.createElement('nimi-shell') as NimiShellElement & {
    openCenterMock: ReturnType<typeof vi.fn>;
  };
  const openCenterMock = vi.fn();
  Object.defineProperty(el, 'ready', { value: true, configurable: true });
  Object.defineProperty(el, 'scope', {
    value: null,
    writable: true,
    configurable: true,
  });
  Object.defineProperty(el, 'locale', { value: 'en', configurable: true });
  Object.defineProperty(el, 'openCenter', {
    value: openCenterMock,
    configurable: true,
  });
  Object.defineProperty(el, 'getSlotState', {
    value: vi.fn(() => null),
    configurable: true,
  });
  el.openCenterMock = openCenterMock;
  document.body.appendChild(el);
  return el;
}

function createFakeScope(options?: {
  readonly viewKey?: string;
  readonly storageInitial?: Record<string, unknown>;
  readonly streamEvents?: NimiLocalAppTextTurnEvent[];
  readonly onStreamCancel?: () => void;
  readonly ocrResult?: NimiDocumentOcr;
}): {
  scope: NimiAppScope;
  abortController: AbortController;
  storageMap: Map<string, unknown>;
  streamTurnMock: ReturnType<typeof vi.fn>;
  uploadStreamMock: ReturnType<typeof vi.fn>;
  submitJobMock: ReturnType<typeof vi.fn>;
  getJobMock: ReturnType<typeof vi.fn>;
  cancelJobMock: ReturnType<typeof vi.fn>;
  writeJsonMock: ReturnType<typeof vi.fn>;
  readJsonMock: ReturnType<typeof vi.fn>;
  removeJsonMock: ReturnType<typeof vi.fn>;
} {
  const abortController = new AbortController();
  const storageMap = new Map<string, unknown>(
    Object.entries(options?.storageInitial ?? {})
  );

  const streamTurnMock = vi.fn(async () => {
    let cancelled = false;
    const events = options?.streamEvents ?? [
      {
        type: 'delta',
        sequence: '1',
        traceId: 'trace-1',
        text: 'Summary: ',
        itemIndex: 0,
      },
      {
        type: 'delta',
        sequence: '2',
        traceId: 'trace-1',
        text: 'Quarterly revenue grew 18% [p.1].',
        itemIndex: 0,
      },
      {
        type: 'completed',
        sequence: '3',
        traceId: 'trace-1',
        finishReason: 'stop',
        usage: { promptTokens: 42, completionTokens: 12, totalTokens: 54 },
      },
    ];
    return {
      cancel: async () => {
        cancelled = true;
        options?.onStreamCancel?.();
      },
      async *[Symbol.asyncIterator]() {
        for (const ev of events) {
          if (cancelled) return;
          await Promise.resolve();
          if (cancelled) return;
          yield ev;
        }
      },
    };
  });

  const uploadStreamMock = vi.fn(async () => ({
    artifactId: 'art-page-1',
    sizeBytes: 128,
    mimeType: 'image/png',
  }));

  const submitJobMock = vi.fn(async () => ({
    job: {
      jobId: 'job-ocr-1',
      scenarioType: 'document-ocr',
      status: 'running',
      progressPercent: 10,
      progressCurrentStep: 0,
      progressTotalSteps: 1,
      reasonCode: '',
      reasonDetail: '',
      artifacts: [],
      traceId: 'trace-ocr-1',
      createdAt: null,
      updatedAt: null,
    },
  }));

  const subscribeJobMock = vi.fn(async () => ({
    cancel: async (): Promise<void> => undefined,
    async *[Symbol.asyncIterator](): AsyncGenerator<NimiLocalAppScenarioJobEvent> {
      yield {
        eventType: 'completed',
        sequence: '1',
        traceId: 'trace-ocr-1',
        timestamp: null,
        job: {
          jobId: 'job-ocr-1',
          scenarioType: 'document-ocr',
          status: 'completed',
          progressPercent: 100,
          progressCurrentStep: 1,
          progressTotalSteps: 1,
          reasonCode: '',
          reasonDetail: '',
          artifacts: [],
          traceId: 'trace-ocr-1',
          createdAt: null,
          updatedAt: null,
        },
      };
    },
  }));

  const getJobMock = vi.fn(async () => ({
    job: {
      jobId: 'job-ocr-1',
      scenarioType: 'document-ocr',
      status: 'completed',
      progressPercent: 100,
      progressCurrentStep: 1,
      progressTotalSteps: 1,
      reasonCode: '',
      reasonDetail: '',
      artifacts: [],
      traceId: 'trace-ocr-1',
      createdAt: null,
      updatedAt: null,
    },
    documentOcr: options?.ocrResult ?? {
      imageArtifactId: 'art-page-1',
      width: 1000,
      height: 1400,
      words: [
        {
          text: 'Invoice',
          box: { x1: 10, y1: 10, x2: 100, y2: 40 },
          blockIndex: 0,
          lineIndex: 0,
        },
        {
          text: '#2026',
          box: { x1: 120, y1: 10, x2: 200, y2: 40 },
          blockIndex: 0,
          lineIndex: 0,
        },
        {
          text: 'Total',
          box: { x1: 10, y1: 60, x2: 80, y2: 90 },
          blockIndex: 1,
          lineIndex: 0,
        },
        {
          text: '$420',
          box: { x1: 90, y1: 60, x2: 160, y2: 90 },
          blockIndex: 1,
          lineIndex: 0,
        },
      ],
    },
    asset: null,
    voiceReference: null,
  }));

  const cancelJobMock = vi.fn(async () => ({
    job: { jobId: 'job-ocr-1', status: 'canceled' },
  }));

  const readJsonMock = vi.fn(async (relativePath: string) => {
    if (!storageMap.has(relativePath)) {
      const err = new Error('NOT_FOUND') as Error & { status?: number };
      err.status = 404;
      throw err;
    }
    const value = storageMap.get(relativePath);
    return {
      value,
      sizeBytes: JSON.stringify(value).length,
    };
  });

  const writeJsonMock = vi.fn(async (relativePath: string, value: unknown) => {
    storageMap.set(relativePath, structuredClone(value));
    return {
      value,
      sizeBytes: JSON.stringify(value).length,
    };
  });

  const removeJsonMock = vi.fn(async (relativePath: string) => {
    const existed = storageMap.delete(relativePath);
    return { removed: existed };
  });

  const scope = {
    viewKey: options?.viewKey ?? 'user-alice',
    signal: abortController.signal,
    features: {
      modelSettings: true,
      localAgents: false,
      agentManagement: false,
    },
    client: {
      ai: {
        text: { streamTurn: streamTurnMock },
        artifacts: { uploadStream: uploadStreamMock },
        scenarioJobs: {
          submit: submitJobMock,
          subscribe: subscribeJobMock,
          get: getJobMock,
          cancel: cancelJobMock,
        },
      },
      storage: {
        readJson: readJsonMock,
        writeJson: writeJsonMock,
        removeJson: removeJsonMock,
      },
    },
  } as unknown as NimiAppScope;

  return {
    scope,
    abortController,
    storageMap,
    streamTurnMock,
    uploadStreamMock,
    submitJobMock,
    getJobMock,
    cancelJobMock,
    writeJsonMock,
    readJsonMock,
    removeJsonMock,
  };
}

describe('BentoPDF Nimi adaptation', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setRequireRuntimeOverride(null);
  });

  afterEach(() => {
    abortAllActiveNimiCalls();
    setRequireRuntimeOverride(null);
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('keeps passive guest-preview startup silent without forcing login or opening Nimi Center', () => {
    const shell = createMockShellElement();
    const requireSpy = vi.fn<() => Promise<NimiRequireRuntimeResult>>(
      async () => ({
        ok: false,
        reason: 'disconnected',
        reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
        prompted: true,
      })
    );
    setRequireRuntimeOverride(requireSpy);

    const observed: Array<NimiAppScope | null> = [];
    const dispose = observeNimiShellPassive({
      onScopeChange: (scope) => observed.push(scope),
    });

    expect(observed).toEqual([null]);
    expect(requireSpy).not.toHaveBeenCalled();
    expect(shell.openCenterMock).not.toHaveBeenCalled();

    dispose();
  });

  it('mounts <nimi-shell> once in index.html without ads, telemetry, SW, or retired status pills', () => {
    const htmlPath = path.resolve(__dirname, '../../index.html');
    const html = readFileSync(htmlPath, 'utf8');

    const shellMatches = html.match(/<nimi-shell\b/gi) ?? [];
    expect(shellMatches).toHaveLength(1);
    expect(html).not.toMatch(/nimi-status-pill/i);
    expect(html).not.toMatch(
      /ads-section|donation-ribbon|ko-fi\.com|sw-register/i
    );
  });

  it('guards AI PDF actions with requireNimiRuntime and cancels cleanly when disconnected', async () => {
    const requireSpy = vi.fn(async () => ({
      ok: false as const,
      reason: 'disconnected' as const,
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: 'main',
    }));
    setRequireRuntimeOverride(requireSpy);

    const result = await streamPdfAiAction({
      mode: 'summarize',
      fileName: 'report.pdf',
      pages: [
        {
          pageNumber: 1,
          text: 'Quarterly revenue reached $12M.',
          charCount: 31,
          likelyScanned: false,
        },
      ],
    });

    expect(requireSpy).toHaveBeenCalledWith({
      feature: 'AI PDF Summary',
      action: 'ai',
      slotId: 'main',
    });
    expect(result).toEqual({
      status: 'connection-required',
      reason: 'disconnected',
      prompted: true,
      slotId: 'main',
    });
  });

  it('streams AI text deltas over the declared main slot and returns usage on completion', async () => {
    const fake = createFakeScope();
    setRequireRuntimeOverride(async () => ({ ok: true, scope: fake.scope }));

    const deltas: string[] = [];
    const result = await streamPdfAiAction({
      mode: 'summarize',
      fileName: 'q4.pdf',
      pages: [
        {
          pageNumber: 1,
          text: 'Revenue increased 18% YoY in Q4.',
          charCount: 32,
          likelyScanned: false,
        },
      ],
      onDelta: (delta) => deltas.push(delta),
    });

    expect(fake.streamTurnMock).toHaveBeenCalledTimes(1);
    const callArg = fake.streamTurnMock.mock.calls[0][0] as {
      selection: { slotId: string };
      messages: Array<{ role: string; text: string }>;
    };
    expect(callArg.selection.slotId).toBe('main');
    expect(callArg.messages.some((m) => m.text.includes('Page 1'))).toBe(true);
    expect(deltas).toEqual(['Summary: ', 'Quarterly revenue grew 18% [p.1].']);
    expect(result.status).toBe('completed');
    if (result.status === 'completed') {
      expect(result.text).toBe('Summary: Quarterly revenue grew 18% [p.1].');
      expect(result.usage?.totalTokens).toBe(54);
    }
  });

  it('cancels in-flight AI stream immediately on user abort or scope revocation', async () => {
    const onCancel = vi.fn();
    const userAbort = new AbortController();
    const fake = createFakeScope({
      onStreamCancel: onCancel,
      streamEvents: [
        {
          type: 'delta',
          sequence: '1',
          traceId: 't-abort',
          text: 'First chunk ',
          itemIndex: 0,
        },
        {
          type: 'delta',
          sequence: '2',
          traceId: 't-abort',
          text: 'Second chunk',
          itemIndex: 0,
        },
        {
          type: 'completed',
          sequence: '3',
          traceId: 't-abort',
          finishReason: 'stop',
        },
      ],
    });
    setRequireRuntimeOverride(async () => ({ ok: true, scope: fake.scope }));

    const result = await streamPdfAiAction({
      mode: 'extract',
      fileName: 'contract.pdf',
      pages: [
        {
          pageNumber: 1,
          text: 'Clause 1: Payment due in 30 days.',
          charCount: 33,
          likelyScanned: false,
        },
      ],
      signal: userAbort.signal,
      onDelta: () => {
        userAbort.abort('user_clicked_stop');
      },
    });

    expect(result.status).toBe('cancelled');
    if (result.status === 'cancelled') {
      expect(result.partialText).toBe('First chunk ');
    }
    expect(onCancel).toHaveBeenCalled();
  });

  it('surfaces runtime stream failures with reasonCode and partial output', async () => {
    const fake = createFakeScope({
      streamEvents: [
        {
          type: 'delta',
          sequence: '1',
          traceId: 't-fail',
          text: 'Partial text',
          itemIndex: 0,
        },
        {
          type: 'failed',
          sequence: '2',
          traceId: 't-fail',
          reasonCode: 'MODEL_UNAVAILABLE',
          actionHint: 'Select an active model in Nimi Center.',
        },
      ],
    });
    setRequireRuntimeOverride(async () => ({ ok: true, scope: fake.scope }));

    const result = await streamPdfAiAction({
      mode: 'qa',
      fileName: 'memo.pdf',
      question: 'Who approved the budget?',
      pages: [
        {
          pageNumber: 1,
          text: 'Approved by Finance.',
          charCount: 20,
          likelyScanned: false,
        },
      ],
    });

    expect(result).toEqual({
      status: 'failed',
      reasonCode: 'MODEL_UNAVAILABLE',
      message: 'MODEL_UNAVAILABLE: Select an active model in Nimi Center.',
      partialText: 'Partial text',
    });
  });

  it('executes optional Nimi document.ocr over the ocr slot and reconstructs reading order', async () => {
    const fake = createFakeScope();
    setRequireRuntimeOverride(async () => ({ ok: true, scope: fake.scope }));

    const result = await runNimiDocumentOcr({
      pages: [{ pageNumber: 2, pngBytes: new Uint8Array([137, 80, 78, 71]) }],
      languages: ['en', 'zh'],
    });

    expect(fake.uploadStreamMock).toHaveBeenCalledTimes(1);
    expect(fake.submitJobMock).toHaveBeenCalledWith(
      {
        type: 'document-ocr',
        imageArtifactId: 'art-page-1',
        languages: ['en', 'zh'],
      },
      { selection: { slotId: 'ocr' } }
    );
    expect(result).toEqual({
      status: 'completed',
      pages: [
        {
          pageNumber: 2,
          text: 'Invoice #2026\n\nTotal $420',
          wordCount: 4,
        },
      ],
    });
  });

  it('isolates guest notes from Nimi PC storage, requires explicit import, and purges cache on revocation', async () => {
    const store = new PdfNotesStore();

    // 1. Save in guest mode -> stays in browser localStorage ONLY
    const guestSave = await store.saveNote({
      fileName: 'guest-doc.pdf',
      pageCount: 3,
      mode: 'summarize',
      title: 'Guest Draft Summary',
      content: 'Only in guest local storage.',
    });
    expect(guestSave.savedTo).toBe('guest');
    expect(window.localStorage.getItem(GUEST_NOTES_STORAGE_KEY)).toContain(
      'Guest Draft Summary'
    );

    // 2. Connect authenticated account Alice -> guest notes are NOT silently merged
    const alice = createFakeScope({
      viewKey: 'alice-key',
      storageInitial: {
        [NIMI_NOTES_STORAGE_PATH]: {
          format: 'bentopdf.ai-notes/v1',
          updatedAt: '2026-12-18T00:00:00.000Z',
          notes: [
            {
              id: 'alice-note-1',
              fileName: 'alice-private.pdf',
              pageCount: 5,
              mode: 'extract',
              title: 'Alice Private Report',
              content: 'Confidential Alice numbers.',
              createdAt: '2026-12-18T00:00:00.000Z',
              updatedAt: '2026-12-18T00:00:00.000Z',
            },
          ],
        },
      },
    });
    await store.setScope(alice.scope, 'alice-key');

    const connectedSnap = store.getSnapshot();
    expect(connectedSnap.mode).toBe('connected');
    expect(connectedSnap.notes.map((n) => n.id)).toEqual(['alice-note-1']);
    expect(connectedSnap.pendingGuestNotesCount).toBe(1);
    expect(alice.writeJsonMock).not.toHaveBeenCalled();

    // 3. Explicit import copies guest draft into Alice's Nimi PC storage and clears guest store
    const importedCount = await store.importGuestNotesToConnectedAccount();
    expect(importedCount).toBe(1);
    expect(alice.writeJsonMock).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(GUEST_NOTES_STORAGE_KEY)).toBeNull();
    expect(store.getSnapshot().notes).toHaveLength(2);
    expect(store.getSnapshot().pendingGuestNotesCount).toBe(0);

    // 4. Revocation / sign-out immediately purges authenticated in-memory notes
    await store.setScope(null, null);
    const afterSignOut = store.getSnapshot();
    expect(afterSignOut.mode).toBe('guest');
    expect(afterSignOut.notes).toEqual([]);
  });

  it('mounts declared <nimi-model-pill> slots cleanly inside the AI PDF Assistant UI', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const store = new PdfNotesStore();
    const controller = new NimiAiAssistantController({
      container,
      notesStore: store,
      onBackToTools: vi.fn(),
    });
    controller.mount();

    const pills = [...container.querySelectorAll('nimi-model-pill')].map((el) =>
      el.getAttribute('slot-id')
    );
    expect(pills).toEqual(['main', 'ocr']);
    expect(container.querySelector('nimi-status-pill')).toBeNull();

    controller.dispose();
  });

  it('enables Save Note once AI streaming completes and persists the note to Nimi PC storage', async () => {
    const fake = createFakeScope();
    setRequireRuntimeOverride(async () => ({ ok: true, scope: fake.scope }));

    const container = document.createElement('div');
    document.body.appendChild(container);
    const store = new PdfNotesStore();
    await store.setScope(fake.scope, 'alice-key');

    const controller = new NimiAiAssistantController({
      container,
      notesStore: store,
      onBackToTools: vi.fn(),
    });
    controller.mount();

    (controller as unknown as { activePdf: unknown }).activePdf = {
      fileName: 'release.pdf',
      fileSize: 512,
      pageCount: 1,
      totalChars: 34,
      scannedPages: [],
      pdfBytes: new Uint8Array(),
      pages: [
        {
          pageNumber: 1,
          text: 'Quarterly revenue grew 18% in Q4.',
          charCount: 33,
          likelyScanned: false,
        },
      ],
    };

    const saveBtn = container.querySelector<HTMLButtonElement>(
      '#nimi-save-note-btn'
    );
    expect(saveBtn?.disabled).toBe(true);

    await (
      controller as unknown as { handleRunAi: () => Promise<void> }
    ).handleRunAi();
    expect(saveBtn?.disabled).toBe(false);

    await (
      controller as unknown as { handleSaveNote: () => Promise<void> }
    ).handleSaveNote();
    expect(fake.writeJsonMock).toHaveBeenCalledTimes(1);
    expect(store.getSnapshot().notes).toHaveLength(1);
    expect(store.getSnapshot().notes[0].fileName).toBe('release.pdf');

    controller.dispose();
  });

  it('treats hyphenated runtime BridgeError not-found as an empty initial notes store', async () => {
    const fake = createFakeScope();
    fake.readJsonMock.mockRejectedValueOnce(
      Object.assign(new Error('not-found'), { code: 'not-found' })
    );
    const store = new PdfNotesStore();
    await store.setScope(fake.scope, 'bob-key');
    expect(store.getSnapshot().mode).toBe('connected');
    expect(store.getSnapshot().notes).toEqual([]);
    expect(store.getSnapshot().lastSyncError).toBeNull();
  });

  it('parses page ranges and builds grounded prompt messages accurately', () => {
    expect(parsePageRange('1-3, 5, 2, 99', 8)).toEqual([1, 2, 3, 5]);
    expect(parsePageRange('', 4)).toEqual([1, 2, 3, 4]);

    const { messages } = buildPdfAiMessages({
      mode: 'translate',
      fileName: 'manual.pdf',
      targetLanguage: 'Simplified Chinese',
      pages: [
        {
          pageNumber: 1,
          text: 'Safety Instructions',
          charCount: 19,
          likelyScanned: false,
        },
      ],
    });
    expect(messages[0].role).toBe('system');
    expect(messages[1].text).toContain('Simplified Chinese');
    expect(messages[1].text).toContain('--- Page 1 ---');

    expect(
      reconstructOcrText({
        imageArtifactId: 'a',
        width: 100,
        height: 100,
        words: [
          {
            text: 'world',
            box: { x1: 50, y1: 0, x2: 90, y2: 10 },
            blockIndex: 0,
            lineIndex: 0,
          },
          {
            text: 'Hello',
            box: { x1: 10, y1: 0, x2: 45, y2: 10 },
            blockIndex: 0,
            lineIndex: 0,
          },
        ],
      })
    ).toBe('Hello world');
  });
});
