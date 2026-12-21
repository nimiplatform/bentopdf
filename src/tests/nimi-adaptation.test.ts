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
  isNimiSlotConfigured,
  isTransientScopeLoss,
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
      const err = Object.assign(new Error('not-found'), {
        code: 'not-found',
        reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND',
      });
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

  it('keeps passive startup silent without forcing login, opening Nimi Center, or showing nag chrome', () => {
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
      onScopeChange: ({ scope }) => observed.push(scope),
    });

    expect(observed).toEqual([null]);
    expect(requireSpy).not.toHaveBeenCalled();
    expect(shell.openCenterMock).not.toHaveBeenCalled();

    dispose();
  });

  it('mounts <nimi-shell> once as an empty sibling in index.html without ads, telemetry, SW, or retired status pills', () => {
    const htmlPath = path.resolve(__dirname, '../../index.html');
    const html = readFileSync(htmlPath, 'utf8');

    const shellMatches = html.match(/<nimi-shell\b/gi) ?? [];
    expect(shellMatches).toHaveLength(1);
    expect(html).toMatch(/<nimi-shell><\/nimi-shell>/i);
    expect(html).not.toMatch(/nimi-status-pill/i);
    expect(html).not.toMatch(/nimi-model-pill/i);
    expect(html).not.toMatch(/Guest Preview Mode|Not connected to Nimi/i);
    expect(html).not.toMatch(
      /ads-section|donation-ribbon|ko-fi\.com|sw-register/i
    );
  });

  it('checks slot readiness via official isNimiSlotReady helper', () => {
    const shell = createMockShellElement();
    const getSlotStateMock = vi.fn((slotId: string) =>
      slotId === 'main'
        ? {
            slotId: 'main',
            capabilityContract: 'text.generate',
            label: 'AI PDF Assistant',
            modelName: 'qwen3-14b',
            source: 'local',
            posture: 'local-configured',
            ready: true,
          }
        : {
            slotId: 'ocr',
            capabilityContract: 'document.ocr',
            label: 'Scanned PDF OCR',
            modelName: '',
            source: 'unset',
            posture: 'unset',
            ready: false,
          }
    );
    Object.defineProperty(shell, 'getSlotState', {
      value: getSlotStateMock,
      configurable: true,
    });

    expect(isNimiSlotConfigured('main')).toBe(true);
    expect(isNimiSlotConfigured('ocr')).toBe(false);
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

  it('preserves user state and retained notes on transient disconnect, and clears private cache only on explicit sign-out or revocation', async () => {
    const shell = createMockShellElement();
    const store = new PdfNotesStore();

    // 1. Save a local draft while offline -> stays in localStorage
    const localSave = await store.saveNote({
      fileName: 'local-doc.pdf',
      pageCount: 3,
      mode: 'summarize',
      title: 'Local Draft Summary',
      content: 'Only in local browser storage.',
    });
    expect(localSave.savedTo).toBe('local');
    expect(window.localStorage.getItem(GUEST_NOTES_STORAGE_KEY)).toContain(
      'Local Draft Summary'
    );

    const dispose = observeNimiShellPassive({
      onScopeChange: ({ scope, viewKey, retained, reason }) => {
        void store.setScope(scope, viewKey, { retained, reason });
      },
      onRevoked: () => {
        store.purgeAuthenticatedCache();
      },
      onDisconnected: ({ manual, retained }) => {
        if (!retained || manual) {
          store.purgeAuthenticatedCache();
        }
      },
    });

    // 2. Connect authenticated account Alice -> local notes are NOT silently merged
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
    await store.setScope(alice.scope, 'alice-key', {
      retained: true,
      reason: 'connected',
    });

    const connectedSnap = store.getSnapshot();
    expect(connectedSnap.mode).toBe('connected');
    expect(connectedSnap.notes.map((n) => n.id)).toEqual(['alice-note-1']);
    expect(alice.writeJsonMock).not.toHaveBeenCalled();

    // 3. Transient disconnect -> aborts in-flight streams only, NEVER wipes active PDF, output, retained notes, or local drafts
    const container = document.createElement('div');
    document.body.appendChild(container);
    const controller = new NimiAiAssistantController({
      container,
      notesStore: store,
      onBackToTools: vi.fn(),
    });
    controller.mount();
    (controller as unknown as { activePdf: unknown }).activePdf = {
      fileName: 'working-session.pdf',
      fileSize: 1024,
      pageCount: 2,
      totalChars: 50,
      scannedPages: [],
      pdfBytes: new Uint8Array(),
      pages: [
        {
          pageNumber: 1,
          text: 'Working draft text on page 1.',
          charCount: 29,
          likelyScanned: false,
        },
      ],
    };
    (controller as unknown as { activeOutput: string }).activeOutput =
      'Unsaved AI summary draft';

    expect(
      isTransientScopeLoss({ retained: true, reason: 'transient-disconnect' })
    ).toBe(true);
    shell.dispatchEvent(
      new CustomEvent('nimi:disconnected', {
        detail: { manual: false, retained: true },
      })
    );
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: null,
          viewKey: 'alice-key',
          retained: true,
          reason: 'transient-disconnect',
        },
      })
    );
    await Promise.resolve();

    const afterTransient = store.getSnapshot();
    expect(afterTransient.mode).toBe('retained');
    expect(afterTransient.notes.map((n) => n.id)).toEqual(['alice-note-1']);
    expect(window.localStorage.getItem(GUEST_NOTES_STORAGE_KEY)).toContain(
      'Local Draft Summary'
    );
    expect(
      (controller as unknown as { activePdf: { fileName: string } | null })
        .activePdf?.fileName
    ).toBe('working-session.pdf');
    expect(
      (controller as unknown as { activeOutput: string }).activeOutput
    ).toBe('Unsaved AI summary draft');
    controller.dispose();

    // 4. Explicit sign-out clears private Nimi PC cache while preserving local drafts
    expect(
      isTransientScopeLoss({ retained: false, reason: 'signed-out' })
    ).toBe(false);
    shell.dispatchEvent(
      new CustomEvent('nimi:scope-change', {
        detail: {
          scope: null,
          viewKey: null,
          retained: false,
          reason: 'signed-out',
        },
      })
    );
    await Promise.resolve();

    const afterSignOut = store.getSnapshot();
    expect(afterSignOut.mode).toBe('local');
    expect(afterSignOut.notes.map((n) => n.title)).toEqual([
      'Local Draft Summary',
    ]);
    expect(afterSignOut.notes.some((n) => n.id === 'alice-note-1')).toBe(false);

    // 5. Reconnect and verify explicit revocation also clears private Nimi PC cache
    await store.setScope(alice.scope, 'alice-key', {
      retained: true,
      reason: 'connected',
    });
    expect(store.getSnapshot().notes.map((n) => n.id)).toEqual([
      'alice-note-1',
    ]);
    shell.dispatchEvent(
      new CustomEvent('nimi:revoked', {
        detail: { reasonCode: 'RUNTIME_CLIENT_SOURCE_PAUSED' },
      })
    );
    await Promise.resolve();
    expect(store.getSnapshot().mode).toBe('local');
    expect(store.getSnapshot().notes.some((n) => n.id === 'alice-note-1')).toBe(
      false
    );

    dispose();
  });

  it('mounts declared <nimi-model-pill> slots cleanly inside AI PDF Assistant with zero status badges or guest-import nags', () => {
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
    expect(container.querySelector('#nimi-storage-badge')).toBeNull();
    expect(container.querySelector('#nimi-connect-storage-btn')).toBeNull();
    expect(container.querySelector('#nimi-guest-import-banner')).toBeNull();
    expect(container.textContent).not.toMatch(
      /Guest Draft|Guest Preview|Not synced|Connect Nimi PC to Sync/i
    );

    controller.dispose();
  });

  it('returns silently on connection-required for AI, OCR, and Open from Nimi PC without showing redundant status banners', async () => {
    setRequireRuntimeOverride(async (options) => ({
      ok: false,
      reason: 'disconnected',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      ...(options?.slotId ? { slotId: options.slotId } : {}),
    }));

    const container = document.createElement('div');
    document.body.appendChild(container);
    const store = new PdfNotesStore();
    const controller = new NimiAiAssistantController({
      container,
      notesStore: store,
      onBackToTools: vi.fn(),
    });
    controller.mount();

    (controller as unknown as { activePdf: unknown }).activePdf = {
      fileName: 'draft.pdf',
      fileSize: 256,
      pageCount: 1,
      totalChars: 24,
      scannedPages: [],
      pdfBytes: new Uint8Array(),
      pages: [
        {
          pageNumber: 1,
          text: 'Hello local PDF content.',
          charCount: 24,
          likelyScanned: false,
        },
      ],
    };

    const banner = container.querySelector<HTMLElement>(
      '#nimi-ai-status-banner'
    );
    await (
      controller as unknown as { handleRunAi: () => Promise<void> }
    ).handleRunAi();
    expect(banner?.classList.contains('hidden')).toBe(true);
    expect(banner?.textContent).toBe('');

    await (
      controller as unknown as {
        handleOpenNotesFromNimiPc: () => Promise<void>;
      }
    ).handleOpenNotesFromNimiPc();
    expect(banner?.classList.contains('hidden')).toBe(true);
    expect(banner?.textContent).toBe('');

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

  it('uses official isNimiStorageNotFoundError for Electron and gRPC not-found codes without swallowing real errors', async () => {
    const fakeElectron = createFakeScope();
    fakeElectron.readJsonMock.mockRejectedValueOnce(
      Object.assign(new Error('not-found'), { code: 'not-found' })
    );
    const store = new PdfNotesStore();
    await store.setScope(fakeElectron.scope, 'bob-key');
    expect(store.getSnapshot().mode).toBe('connected');
    expect(store.getSnapshot().notes).toEqual([]);
    expect(store.getSnapshot().lastSyncError).toBeNull();

    const fakeGrpc = createFakeScope();
    fakeGrpc.readJsonMock.mockRejectedValueOnce(
      Object.assign(new Error('entry missing'), {
        reasonCode: 'APP_STORAGE_ENTRY_NOT_FOUND',
      })
    );
    await store.setScope(fakeGrpc.scope, 'carol-key');
    expect(store.getSnapshot().mode).toBe('connected');
    expect(store.getSnapshot().notes).toEqual([]);
    expect(store.getSnapshot().lastSyncError).toBeNull();

    const fakeDenied = createFakeScope();
    fakeDenied.readJsonMock.mockRejectedValueOnce(
      Object.assign(new Error('permission denied'), {
        code: 'PERMISSION_DENIED',
      })
    );
    await store.setScope(fakeDenied.scope, 'dave-key');
    expect(store.getSnapshot().lastSyncError).toBe('permission denied');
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

  it('clears private cached notes and opened authenticated notes immediately on cross-account viewKey switch and session-changed', async () => {
    expect(
      isTransientScopeLoss({ retained: false, reason: 'session-changed' })
    ).toBe(false);
    expect(isTransientScopeLoss({ reason: 'session-changed' })).toBe(false);
    expect(
      isTransientScopeLoss({ retained: false, reason: 'manual-disconnect' })
    ).toBe(false);
    expect(
      isTransientScopeLoss({ retained: true, reason: 'transient-disconnect' })
    ).toBe(true);

    const store = new PdfNotesStore();
    const alice = createFakeScope({
      viewKey: 'alice-key',
      storageInitial: {
        [NIMI_NOTES_STORAGE_PATH]: {
          format: 'bentopdf.ai-notes/v1',
          updatedAt: '2026-12-21T00:00:00.000Z',
          notes: [
            {
              id: 'alice-secret-1',
              fileName: 'alice-tax.pdf',
              pageCount: 2,
              mode: 'summarize',
              title: 'Alice Secret Note',
              content: 'Confidential Alice summary',
              createdAt: '2026-12-21T00:00:00.000Z',
              updatedAt: '2026-12-21T00:00:00.000Z',
            },
          ],
        },
      },
    });
    await store.setScope(alice.scope, 'alice-key', {
      retained: true,
      reason: 'connected',
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    const controller = new NimiAiAssistantController({
      container,
      notesStore: store,
      onBackToTools: vi.fn(),
    });
    controller.mount();

    // Open Alice's private note into the output viewer
    const openBtn = container.querySelector<HTMLButtonElement>(
      '#nimi-notes-list button'
    );
    expect(openBtn).not.toBeNull();
    openBtn?.click();
    expect(container.querySelector('#nimi-output-body')?.textContent).toContain(
      'Confidential Alice summary'
    );

    // Switch directly to Bob without explicit nextViewKey; even if Bob's read fails,
    // Alice's notes and opened output must be cleared immediately.
    const bob = createFakeScope({ viewKey: 'bob-key' });
    bob.readJsonMock.mockRejectedValueOnce(new Error('network blip'));
    await store.setScope(bob.scope, null, {
      retained: false,
      reason: 'connected',
    });

    expect(store.getSnapshot().viewKey).toBe('bob-key');
    expect(store.getSnapshot().notes).toEqual([]);
    expect(
      container.querySelector('#nimi-output-body')?.textContent
    ).not.toContain('Confidential Alice summary');

    controller.dispose();
  });

  it('preserves active PDF and prior AI output when user cancels connection-required prompt', async () => {
    setRequireRuntimeOverride(async () => ({
      ok: false,
      reason: 'disconnected',
      reasonCode: NIMI_CONNECTION_REQUIRED_REASON_CODE,
      prompted: true,
      slotId: 'main',
    }));

    const container = document.createElement('div');
    document.body.appendChild(container);
    const store = new PdfNotesStore();
    const controller = new NimiAiAssistantController({
      container,
      notesStore: store,
      onBackToTools: vi.fn(),
    });
    controller.mount();

    (controller as unknown as { activePdf: unknown }).activePdf = {
      fileName: 'keep-me.pdf',
      fileSize: 512,
      pageCount: 1,
      totalChars: 24,
      scannedPages: [],
      pdfBytes: new Uint8Array(),
      pages: [
        {
          pageNumber: 1,
          text: 'Preserved local PDF text.',
          charCount: 25,
          likelyScanned: false,
        },
      ],
    };
    (controller as unknown as { activeOutput: string }).activeOutput =
      'Existing local draft output';

    await (
      controller as unknown as { handleRunAi: () => Promise<void> }
    ).handleRunAi();

    expect(
      (controller as unknown as { activePdf: { fileName: string } | null })
        .activePdf?.fileName
    ).toBe('keep-me.pdf');
    expect(
      (controller as unknown as { activeOutput: string }).activeOutput
    ).toBe('Existing local draft output');

    controller.dispose();
  });
});
