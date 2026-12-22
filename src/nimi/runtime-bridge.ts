import {
  getNimiShell,
  isNimiConnectionRequiredResult,
  isNimiSlotReady,
  requireNimiRuntime,
  waitForNimiShell,
  type NimiAppScope,
  type NimiAppSessionSnapshot,
  type NimiRequireRuntimeOptions,
  type NimiRequireRuntimeReason,
  type NimiRequireRuntimeResult,
  type NimiScopeChangeReason,
  type NimiShellElement,
} from '@nimiplatform/app-shell';
import type {
  NimiDocumentOcr,
  NimiLocalAppTextMessage,
} from '@nimiplatform/sdk/app';

export type PdfAiTaskMode = 'summarize' | 'extract' | 'translate' | 'qa';

export interface PdfPageText {
  readonly pageNumber: number;
  readonly text: string;
  readonly charCount: number;
  readonly likelyScanned: boolean;
}

export interface PdfQaTurn {
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

export interface PdfAiStreamOptions {
  readonly mode: PdfAiTaskMode;
  readonly fileName: string;
  readonly pages: readonly PdfPageText[];
  readonly targetLanguage?: string;
  readonly question?: string;
  readonly customInstruction?: string;
  readonly qaHistory?: readonly PdfQaTurn[];
  readonly signal?: AbortSignal;
  readonly onDelta?: (delta: string, accumulated: string) => void;
  readonly onReasoning?: (summary: string) => void;
}

export type PdfAiStreamResult =
  | {
      readonly status: 'completed';
      readonly text: string;
      readonly finishReason: string;
      readonly truncatedContext: boolean;
      readonly modelName?: string;
      readonly usage?: {
        readonly promptTokens?: number;
        readonly completionTokens?: number;
        readonly totalTokens?: number;
      };
    }
  | {
      readonly status: 'connection-required';
      readonly reason: NimiRequireRuntimeReason;
      readonly prompted: boolean;
      readonly slotId?: string;
    }
  | {
      readonly status: 'cancelled';
      readonly partialText: string;
    }
  | {
      readonly status: 'failed';
      readonly message: string;
      readonly reasonCode?: string;
      readonly partialText: string;
    };

export interface OcrPageInput {
  readonly pageNumber: number;
  readonly pngBytes: Uint8Array;
}

export interface PdfOcrOptions {
  readonly pages: readonly OcrPageInput[];
  readonly languages: readonly string[];
  readonly signal?: AbortSignal;
  readonly onPageProgress?: (
    completedPages: number,
    totalPages: number,
    pageNumber: number
  ) => void;
}

export type PdfOcrResult =
  | {
      readonly status: 'completed';
      readonly pages: readonly {
        readonly pageNumber: number;
        readonly text: string;
        readonly wordCount: number;
      }[];
    }
  | {
      readonly status: 'connection-required';
      readonly reason: NimiRequireRuntimeReason;
      readonly prompted: boolean;
      readonly slotId?: string;
    }
  | {
      readonly status: 'cancelled';
      readonly pages: readonly {
        readonly pageNumber: number;
        readonly text: string;
        readonly wordCount: number;
      }[];
    }
  | {
      readonly status: 'failed';
      readonly message: string;
    };

export type RequireRuntimeFn = (
  options?: NimiRequireRuntimeOptions
) => Promise<NimiRequireRuntimeResult>;

const MAX_CONTEXT_CHARS = 60_000;

let customRequireRuntime: RequireRuntimeFn | null = null;
const activeAborters = new Set<() => void>();

/** Test seam to inject a deterministic `requireNimiRuntime` mock. */
export function setRequireRuntimeOverride(fn: RequireRuntimeFn | null): void {
  customRequireRuntime = fn;
}

export async function guardNimiRuntime(
  options: NimiRequireRuntimeOptions
): Promise<NimiRequireRuntimeResult> {
  const fn = customRequireRuntime ?? requireNimiRuntime;
  return fn(options);
}

/** Immediately aborts all in-flight AI text streams and OCR jobs. */
export function abortAllActiveNimiCalls(): void {
  const callbacks = [...activeAborters];
  activeAborters.clear();
  for (const cancel of callbacks) {
    try {
      cancel();
    } catch {
      // Best-effort abort during teardown or revocation.
    }
  }
}

export interface NimiScopeChangePayload {
  readonly scope: NimiAppScope | null;
  readonly viewKey: string | null;
  readonly retained?: boolean;
  readonly reason?: NimiScopeChangeReason;
}

export interface NimiDisconnectedPayload {
  readonly manual: boolean;
  readonly retained: boolean;
}

/**
 * Returns true when a scope loss is transient (active workspace, PDF state,
 * drafts, and retained notes must be preserved; only in-flight streams abort).
 * Returns false ONLY on explicit sign-out, revocation, manual disconnect, or
 * non-retained session loss where private Nimi PC caches must be cleared.
 */
export function isTransientScopeLoss(
  detail:
    | {
        readonly retained?: boolean;
        readonly reason?: NimiScopeChangeReason;
      }
    | null
    | undefined
): boolean {
  if (!detail) return true;
  if (detail.reason === 'signed-out' || detail.reason === 'revoked') {
    return false;
  }
  if (detail.retained === true || detail.reason === 'transient-disconnect') {
    return true;
  }
  if (
    detail.retained === false ||
    detail.reason === 'manual-disconnect' ||
    detail.reason === 'session-changed'
  ) {
    return false;
  }
  return true;
}

/** Checks whether a declared AI slot is configured and ready via official app-shell helper. */
export function isNimiSlotConfigured(slotId: 'main' | 'ocr'): boolean {
  return isNimiSlotReady(getNimiShell()?.getSlotState(slotId));
}

/**
 * Returns the stable view identity from App Shell 0.28.0 `snapshot.view.viewKey`.
 * Never falls back to ephemeral `scope.viewKey` (`connectionKey`).
 */
export function getShellStableViewKey(
  shell: NimiShellElement | null | undefined = getNimiShell()
): string | null {
  const snapshot = shell?.snapshot;
  if (!snapshot || snapshot.revoked) {
    return null;
  }
  return snapshot.view?.viewKey ?? null;
}

export interface NimiShellObserverHandlers {
  readonly onScopeChange?: (detail: NimiScopeChangePayload) => void;
  readonly onRevoked?: (reasonCode?: string) => void;
  readonly onDisconnected?: (detail: NimiDisconnectedPayload) => void;
}

/**
 * Passively observes `<nimi-shell>` lifecycle events without ever calling
 * `requireNimiRuntime` or opening Nimi Center on page load.
 */
export function observeNimiShellPassive(
  handlers: NimiShellObserverHandlers
): () => void {
  let disposed = false;
  let boundShell: NimiShellElement | null = null;
  let hasEmittedInitial = false;
  let lastEmittedRevoked = false;
  let lastScope: NimiAppScope | null = null;
  let lastViewKey: string | null = null;

  const emitRevoked = (reasonCode?: string): void => {
    abortAllActiveNimiCalls();
    if (lastEmittedRevoked) {
      return;
    }
    lastEmittedRevoked = true;
    hasEmittedInitial = true;
    lastScope = null;
    lastViewKey = null;
    handlers.onRevoked?.(reasonCode);
    handlers.onScopeChange?.({
      scope: null,
      viewKey: null,
      retained: false,
      reason: 'revoked',
    });
  };

  const reconcileSnapshot = (snapshot: NimiAppSessionSnapshot): void => {
    if (snapshot.revoked) {
      emitRevoked(snapshot.issue?.reasonCode);
      return;
    }

    lastEmittedRevoked = false;
    const view = snapshot.view ?? null;
    const nextScope = view?.scope ?? null;
    const nextViewKey = view?.viewKey ?? null;

    if (
      hasEmittedInitial &&
      nextScope === lastScope &&
      nextViewKey === lastViewKey
    ) {
      return;
    }

    let retained: boolean;
    let reason: NimiScopeChangeReason | undefined;
    if (nextScope !== null) {
      retained = nextViewKey !== null && nextViewKey === lastViewKey;
      reason = 'connected';
    } else if (snapshot.identity.status === 'signed-out') {
      retained = false;
      reason = 'signed-out';
    } else if (
      snapshot.runtime.status === 'disconnected' &&
      snapshot.runtime.reason === 'manual-disconnect'
    ) {
      retained = false;
      reason = 'manual-disconnect';
    } else if (
      nextViewKey !== null &&
      (lastViewKey === null || nextViewKey === lastViewKey)
    ) {
      retained = true;
      reason = 'transient-disconnect';
    } else if (lastViewKey !== null) {
      retained = false;
      reason = 'session-changed';
    } else {
      retained = true;
      reason = undefined;
    }

    if (!nextScope) {
      abortAllActiveNimiCalls();
    }
    hasEmittedInitial = true;
    lastScope = nextScope;
    lastViewKey = nextViewKey;
    handlers.onScopeChange?.({
      scope: nextScope,
      viewKey: nextViewKey,
      retained,
      ...(reason ? { reason } : {}),
    });
  };

  const handleReady = (event: Event) => {
    const detail = (
      event as CustomEvent<{
        readonly shell?: NimiShellElement;
        readonly snapshot?: NimiAppSessionSnapshot;
      }>
    ).detail;
    const snapshot = detail?.snapshot ?? boundShell?.snapshot;
    if (snapshot) {
      reconcileSnapshot(snapshot);
    }
  };

  const handleStateChange = (event: Event) => {
    const detail = (
      event as CustomEvent<{
        readonly snapshot?: NimiAppSessionSnapshot;
      }>
    ).detail;
    const snapshot = detail?.snapshot ?? boundShell?.snapshot;
    if (snapshot) {
      reconcileSnapshot(snapshot);
    }
  };

  const handleScopeChange = (event: Event) => {
    const detail = (
      event as CustomEvent<{
        readonly scope?: NimiAppScope | null;
        readonly viewKey?: string | null;
        readonly retained?: boolean;
        readonly reason?: NimiScopeChangeReason;
      }>
    ).detail;
    const snapshot = boundShell?.snapshot;
    if (snapshot?.revoked || detail?.reason === 'revoked') {
      emitRevoked(snapshot?.issue?.reasonCode);
      return;
    }

    const snapshotView = snapshot?.view ?? null;
    const scope = detail?.scope ?? null;

    // Validate stable viewKey against shell.snapshot.view; never fall back to ephemeral scope.viewKey.
    let viewKey: string | null = null;
    if (scope !== null) {
      if (snapshotView && snapshotView.scope === scope) {
        viewKey = snapshotView.viewKey;
      } else if (
        typeof detail?.viewKey === 'string' &&
        detail.viewKey.length > 0
      ) {
        viewKey = detail.viewKey;
      } else if (snapshotView) {
        viewKey = snapshotView.viewKey;
      }
    } else {
      const explicitClear =
        detail?.retained === false ||
        detail?.reason === 'signed-out' ||
        detail?.reason === 'manual-disconnect' ||
        detail?.reason === 'session-changed';
      if (explicitClear) {
        viewKey = null;
      } else if (detail && 'viewKey' in detail) {
        viewKey = detail.viewKey ?? null;
      } else {
        viewKey = snapshotView?.viewKey ?? null;
      }
    }

    if (!scope) {
      abortAllActiveNimiCalls();
    }
    lastEmittedRevoked = false;
    hasEmittedInitial = true;
    lastScope = scope;
    lastViewKey = viewKey;
    handlers.onScopeChange?.({
      scope,
      viewKey,
      retained: detail?.retained,
      reason: detail?.reason,
    });
  };

  const handleRevoked = (event: Event) => {
    const detail = (event as CustomEvent<{ readonly reasonCode?: string }>)
      .detail;
    emitRevoked(detail?.reasonCode ?? boundShell?.snapshot?.issue?.reasonCode);
  };

  const handleDisconnected = (event: Event) => {
    abortAllActiveNimiCalls();
    const detail = (
      event as CustomEvent<{
        readonly manual?: boolean;
        readonly retained?: boolean;
      }>
    ).detail;
    const manual = Boolean(detail?.manual);
    const retained = detail?.retained ?? !manual;
    handlers.onDisconnected?.({ manual, retained });

    const nextViewKey = retained
      ? (boundShell?.snapshot?.view?.viewKey ?? lastViewKey)
      : null;
    if (lastScope !== null || (!retained && lastViewKey !== null)) {
      lastScope = null;
      lastViewKey = nextViewKey;
      handlers.onScopeChange?.({
        scope: null,
        viewKey: nextViewKey,
        retained,
        reason: manual
          ? 'manual-disconnect'
          : retained
            ? 'transient-disconnect'
            : 'session-changed',
      });
    }
  };

  const attach = (shell: NimiShellElement) => {
    if (disposed || boundShell === shell) return;
    boundShell = shell;
    shell.addEventListener('nimi:ready', handleReady);
    shell.addEventListener('nimi:state-change', handleStateChange);
    shell.addEventListener('nimi:scope-change', handleScopeChange);
    shell.addEventListener('nimi:revoked', handleRevoked);
    shell.addEventListener('nimi:disconnected', handleDisconnected);

    // Emit initial passive snapshot without triggering any prompt.
    const snapshot = shell.snapshot;
    if (snapshot) {
      reconcileSnapshot(snapshot);
    } else {
      hasEmittedInitial = true;
      handlers.onScopeChange?.({
        scope: null,
        viewKey: null,
        retained: true,
      });
    }
  };

  const existing = getNimiShell();
  if (existing) {
    attach(existing);
  } else if (typeof document !== 'undefined') {
    void waitForNimiShell({ timeoutMs: 8_000 })
      .then((shell) => attach(shell))
      .catch(() => {
        // Standalone test or non-shell preview: remain passively ready without prompts.
      });
  }

  return () => {
    disposed = true;
    if (boundShell) {
      boundShell.removeEventListener('nimi:ready', handleReady);
      boundShell.removeEventListener('nimi:state-change', handleStateChange);
      boundShell.removeEventListener('nimi:scope-change', handleScopeChange);
      boundShell.removeEventListener('nimi:revoked', handleRevoked);
      boundShell.removeEventListener('nimi:disconnected', handleDisconnected);
      boundShell = null;
    }
  };
}

export function buildDocumentContext(pages: readonly PdfPageText[]): {
  readonly text: string;
  readonly truncated: boolean;
} {
  let out = '';
  let truncated = false;
  for (const page of pages) {
    const trimmed = page.text.trim();
    if (!trimmed) continue;
    const block = `--- Page ${page.pageNumber} ---\n${trimmed}\n\n`;
    if (out.length + block.length > MAX_CONTEXT_CHARS) {
      const remaining = Math.max(0, MAX_CONTEXT_CHARS - out.length);
      if (remaining > 120) {
        out += block.slice(0, remaining) + '\n[... truncated ...]\n';
      }
      truncated = true;
      break;
    }
    out += block;
  }
  return { text: out.trim(), truncated };
}

export function buildPdfAiMessages(options: PdfAiStreamOptions): {
  readonly messages: NimiLocalAppTextMessage[];
  readonly truncatedContext: boolean;
} {
  const { text: docText, truncated } = buildDocumentContext(options.pages);
  const extra = options.customInstruction?.trim();
  const pageCount = options.pages.length;

  const baseSystem = [
    `You are BentoPDF's local-first AI PDF Assistant analyzing the document "${options.fileName}" (${pageCount} page(s)).`,
    'Ground every claim strictly in the provided PDF text. Cite page numbers inline as [p.N] whenever referencing facts, figures, or quotes.',
    'If the document text does not contain the answer, state clearly that it is not present in the extracted pages.',
  ].join(' ');

  const messages: NimiLocalAppTextMessage[] = [
    { role: 'system', text: baseSystem },
  ];

  if (options.mode === 'summarize') {
    const prompt = [
      'Provide a clear, well-structured Markdown summary of this PDF with:',
      '1. **Executive Summary** (3–5 sentences)',
      '2. **Key Takeaways** (bulleted with [p.N] citations)',
      '3. **Key Dates, Entities, or Numbers** (if present)',
      '4. **Section Outline**',
      extra ? `\nAdditional user instructions: ${extra}` : '',
      `\nDocument text:\n${docText}`,
    ]
      .filter(Boolean)
      .join('\n');
    messages.push({ role: 'user', text: prompt });
  } else if (options.mode === 'extract') {
    const prompt = [
      'Extract all structured data, tables, key fields, dates, monetary values, and action items from this PDF.',
      'Format tabular data as clean GitHub-Flavored Markdown tables, and list key metadata/action items with [p.N] page citations.',
      extra ? `\nAdditional user instructions: ${extra}` : '',
      `\nDocument text:\n${docText}`,
    ]
      .filter(Boolean)
      .join('\n');
    messages.push({ role: 'user', text: prompt });
  } else if (options.mode === 'translate') {
    const target = options.targetLanguage?.trim() || 'Simplified Chinese';
    const prompt = [
      `Translate the following PDF content faithfully into ${target}.`,
      'Preserve headings, bullet lists, tables, numbers, and [Page N] markers. Do not omit content or add commentary outside the translation.',
      extra ? `\nAdditional user instructions: ${extra}` : '',
      `\nDocument text:\n${docText}`,
    ]
      .filter(Boolean)
      .join('\n');
    messages.push({ role: 'user', text: prompt });
  } else {
    messages.push({
      role: 'user',
      text: `Reference PDF document ("${options.fileName}"):\n\n${docText}`,
    });
    messages.push({
      role: 'assistant',
      text: 'I have read the extracted pages of the PDF and am ready to answer grounded questions with [p.N] page citations.',
    });
    for (const turn of options.qaHistory ?? []) {
      if (turn.text.trim()) {
        messages.push({ role: turn.role, text: turn.text });
      }
    }
    const question = options.question?.trim() || 'What is this document about?';
    messages.push({
      role: 'user',
      text: extra
        ? `${question}\n\nAdditional instructions: ${extra}`
        : question,
    });
  }

  return { messages, truncatedContext: truncated };
}

function featureLabelForMode(mode: PdfAiTaskMode): string {
  switch (mode) {
    case 'summarize':
      return 'AI PDF Summary';
    case 'extract':
      return 'AI PDF Data Extraction';
    case 'translate':
      return 'AI PDF Translation';
    case 'qa':
      return 'AI PDF Q&A';
  }
}

export async function streamPdfAiAction(
  options: PdfAiStreamOptions
): Promise<PdfAiStreamResult> {
  const { messages, truncatedContext } = buildPdfAiMessages(options);
  const guard = await guardNimiRuntime({
    feature: featureLabelForMode(options.mode),
    action: 'ai',
    slotId: 'main',
  });

  if (isNimiConnectionRequiredResult(guard)) {
    return {
      status: 'connection-required',
      reason: guard.reason,
      prompted: guard.prompted,
      slotId: guard.slotId,
    };
  }
  if (!guard.ok) {
    return {
      status: 'failed',
      message: 'Nimi runtime unavailable.',
      partialText: '',
    };
  }

  const scope = guard.scope;
  if (scope.signal.aborted || options.signal?.aborted) {
    return { status: 'cancelled', partialText: '' };
  }

  let cancelled = false;
  let cancelStream: (() => Promise<void>) | null = null;
  const abortCall = (): void => {
    cancelled = true;
    void cancelStream?.().catch((): undefined => undefined);
  };

  activeAborters.add(abortCall);
  scope.signal.addEventListener('abort', abortCall, { once: true });
  options.signal?.addEventListener('abort', abortCall, { once: true });

  let accumulated = '';
  let finishReason = 'stop';
  let usage:
    | {
        promptTokens?: number;
        completionTokens?: number;
        totalTokens?: number;
      }
    | undefined;

  try {
    const stream = await scope.client.ai.text.streamTurn({
      selection: { slotId: 'main' },
      messages,
      temperature:
        options.mode === 'translate' || options.mode === 'extract' ? 0.2 : 0.4,
    });
    cancelStream = (): Promise<void> => stream.cancel();

    if (cancelled || scope.signal.aborted || options.signal?.aborted) {
      await stream.cancel().catch((): undefined => undefined);
      return { status: 'cancelled', partialText: accumulated };
    }

    let sawTerminal = false;
    for await (const event of stream) {
      if (cancelled || scope.signal.aborted || options.signal?.aborted) {
        await stream.cancel().catch((): undefined => undefined);
        return { status: 'cancelled', partialText: accumulated };
      }

      if (event.type === 'delta') {
        accumulated += event.text;
        options.onDelta?.(event.text, accumulated);
      } else if (event.type === 'reasoning-summary') {
        options.onReasoning?.(event.text);
      } else if (event.type === 'completed') {
        sawTerminal = true;
        finishReason = event.finishReason;
        if (event.usage) {
          usage = {
            promptTokens: event.usage.promptTokens,
            completionTokens: event.usage.completionTokens,
            totalTokens: event.usage.totalTokens,
          };
        }
        break;
      } else if (event.type === 'failed') {
        sawTerminal = true;
        const msg = event.actionHint
          ? `${event.reasonCode}: ${event.actionHint}`
          : `AI generation failed (${event.reasonCode})`;
        return {
          status: 'failed',
          message: msg,
          reasonCode: event.reasonCode,
          partialText: accumulated,
        };
      }
    }

    if (cancelled || scope.signal.aborted || options.signal?.aborted) {
      return { status: 'cancelled', partialText: accumulated };
    }

    if (!sawTerminal) {
      return {
        status: 'failed',
        message: 'Nimi Runtime stream ended unexpectedly without completion.',
        partialText: accumulated,
      };
    }

    const mainSlot = getNimiShell()?.getSlotState('main');
    const modelName = isNimiSlotReady(mainSlot)
      ? mainSlot?.modelName
      : undefined;
    return {
      status: 'completed',
      text: accumulated,
      finishReason,
      truncatedContext,
      ...(modelName ? { modelName } : {}),
      ...(usage ? { usage } : {}),
    };
  } catch (error) {
    if (cancelled || scope.signal.aborted || options.signal?.aborted) {
      return { status: 'cancelled', partialText: accumulated };
    }
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: 'failed',
      message,
      partialText: accumulated,
    };
  } finally {
    activeAborters.delete(abortCall);
    scope.signal.removeEventListener('abort', abortCall);
    options.signal?.removeEventListener('abort', abortCall);
  }
}

/** Reconstructs clean reading-order text from Nimi `document.ocr` word output. */
export function reconstructOcrText(ocr: NimiDocumentOcr | undefined): string {
  if (!ocr || !Array.isArray(ocr.words) || ocr.words.length === 0) {
    return '';
  }
  const sorted = [...ocr.words].sort((a, b) => {
    if (a.blockIndex !== b.blockIndex) return a.blockIndex - b.blockIndex;
    if (a.lineIndex !== b.lineIndex) return a.lineIndex - b.lineIndex;
    return a.box.x1 - b.box.x1;
  });

  const blocks = new Map<number, Map<number, string[]>>();
  for (const word of sorted) {
    const token = word.text.trim();
    if (!token) continue;
    let lines = blocks.get(word.blockIndex);
    if (!lines) {
      lines = new Map();
      blocks.set(word.blockIndex, lines);
    }
    let words = lines.get(word.lineIndex);
    if (!words) {
      words = [];
      lines.set(word.lineIndex, words);
    }
    words.push(token);
  }

  const paragraphs: string[] = [];
  for (const [, lines] of [...blocks.entries()].sort((a, b) => a[0] - b[0])) {
    const lineStrings = [...lines.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, words]) => words.join(' '));
    paragraphs.push(lineStrings.join('\n'));
  }
  return paragraphs.join('\n\n');
}

export async function runNimiDocumentOcr(
  options: PdfOcrOptions
): Promise<PdfOcrResult> {
  const guard = await guardNimiRuntime({
    feature: 'Scanned PDF OCR',
    action: 'ai',
    slotId: 'ocr',
  });

  if (isNimiConnectionRequiredResult(guard)) {
    return {
      status: 'connection-required',
      reason: guard.reason,
      prompted: guard.prompted,
      slotId: guard.slotId,
    };
  }
  if (!guard.ok) {
    return {
      status: 'failed',
      message: 'Nimi OCR unavailable.',
    };
  }

  const scope = guard.scope;
  const controller = new AbortController();
  let activeJobId: string | null = null;
  let cancelSub: (() => Promise<void>) | null = null;

  const abortCall = (): void => {
    controller.abort('cancelled');
    void cancelSub?.().catch((): undefined => undefined);
    if (activeJobId) {
      const jobToCancel = activeJobId;
      activeJobId = null;
      void scope.client.ai.scenarioJobs
        .cancel(jobToCancel, 'cancelled_by_user')
        .catch((): undefined => undefined);
    }
  };

  activeAborters.add(abortCall);
  scope.signal.addEventListener('abort', abortCall, { once: true });
  options.signal?.addEventListener('abort', abortCall, { once: true });

  const results: Array<{
    pageNumber: number;
    text: string;
    wordCount: number;
  }> = [];

  try {
    const languages =
      options.languages.length > 0 ? [...options.languages] : ['en', 'zh'];

    for (let index = 0; index < options.pages.length; index += 1) {
      const page = options.pages[index];
      if (controller.signal.aborted || scope.signal.aborted) {
        return { status: 'cancelled', pages: results };
      }

      const uploaded = await scope.client.ai.artifacts.uploadStream({
        body: page.pngBytes,
        mimeType: 'image/png',
        signal: controller.signal,
      });

      if (controller.signal.aborted || scope.signal.aborted) {
        return { status: 'cancelled', pages: results };
      }

      const submitted = await scope.client.ai.scenarioJobs.submit(
        {
          type: 'document-ocr',
          imageArtifactId: uploaded.artifactId,
          languages,
        },
        {
          selection: { slotId: 'ocr' },
        }
      );

      activeJobId = submitted.job.jobId;
      let finalStatus = submitted.job.status;

      if (
        finalStatus !== 'completed' &&
        finalStatus !== 'failed' &&
        finalStatus !== 'canceled' &&
        finalStatus !== 'timeout'
      ) {
        const subscription = await scope.client.ai.scenarioJobs.subscribe(
          submitted.job.jobId
        );
        cancelSub = (): Promise<void> => subscription.cancel();
        for await (const event of subscription) {
          if (controller.signal.aborted || scope.signal.aborted) {
            await subscription.cancel().catch((): undefined => undefined);
            return { status: 'cancelled', pages: results };
          }
          finalStatus = event.job.status;
          if (
            finalStatus === 'completed' ||
            finalStatus === 'failed' ||
            finalStatus === 'canceled' ||
            finalStatus === 'timeout'
          ) {
            break;
          }
        }
        cancelSub = null;
      }

      activeJobId = null;

      if (controller.signal.aborted || scope.signal.aborted) {
        return { status: 'cancelled', pages: results };
      }

      if (finalStatus === 'canceled') {
        return { status: 'cancelled', pages: results };
      }
      if (finalStatus !== 'completed') {
        const snapshot = await scope.client.ai.scenarioJobs.get(
          submitted.job.jobId
        );
        const detail =
          snapshot.job.reasonDetail ||
          snapshot.job.reasonCode ||
          `OCR job ended with status ${finalStatus}`;
        return {
          status: 'failed',
          message: `Page ${page.pageNumber}: ${detail}`,
        };
      }

      const completed = await scope.client.ai.scenarioJobs.get(
        submitted.job.jobId
      );
      const text = reconstructOcrText(completed.documentOcr);
      results.push({
        pageNumber: page.pageNumber,
        text,
        wordCount: completed.documentOcr?.words.length ?? 0,
      });
      options.onPageProgress?.(
        index + 1,
        options.pages.length,
        page.pageNumber
      );
    }

    return { status: 'completed', pages: results };
  } catch (error) {
    if (controller.signal.aborted || scope.signal.aborted) {
      return { status: 'cancelled', pages: results };
    }
    return {
      status: 'failed',
      message: error instanceof Error ? error.message : String(error),
    };
  } finally {
    activeAborters.delete(abortCall);
    scope.signal.removeEventListener('abort', abortCall);
    options.signal?.removeEventListener('abort', abortCall);
  }
}
