import { isNimiConnectionRequiredResult } from '@nimiplatform/app-shell';
import DOMPurify from 'dompurify';
import { createIcons, icons } from 'lucide';
import { marked } from 'marked';

import { downloadFile, escapeHtml, formatBytes } from '../js/utils/helpers.js';
import { detectNimiUiLocale, nt, type NimiUiLocale } from './i18n.js';
import { PdfNotesStore, type PdfAnalysisNote } from './notes-storage.js';
import {
  extractLocalPdfText,
  parsePageRange,
  renderPdfPageToPng,
  type ExtractedLocalPdf,
} from './pdf-extractor.js';
import {
  getShellStableViewKey,
  guardNimiRuntime,
  runNimiDocumentOcr,
  streamPdfAiAction,
  type PdfAiTaskMode,
  type PdfQaTurn,
} from './runtime-bridge.js';

const TRANSLATION_TARGETS = [
  'Simplified Chinese (简体中文)',
  'English',
  'Traditional Chinese (繁體中文)',
  'Japanese (日本語)',
  'Korean (한국어)',
  'Spanish (Español)',
  'French (Français)',
  'German (Deutsch)',
] as const;

const OCR_LANGUAGE_PRESETS: ReadonlyArray<{
  readonly label: string;
  readonly codes: readonly string[];
}> = [
  { label: 'English + Chinese (en, zh)', codes: ['en', 'zh'] },
  { label: 'English (en)', codes: ['en'] },
  { label: 'Chinese (zh)', codes: ['zh'] },
  { label: 'Japanese + English (ja, en)', codes: ['ja', 'en'] },
  { label: 'Korean + English (ko, en)', codes: ['ko', 'en'] },
];

export interface AiAssistantControllerOptions {
  readonly container: HTMLElement;
  readonly notesStore: PdfNotesStore;
  readonly onBackToTools: () => void;
}

export class NimiAiAssistantController {
  private readonly container: HTMLElement;
  private readonly notesStore: PdfNotesStore;
  private readonly onBackToTools: () => void;
  private readonly locale: NimiUiLocale;

  private activePdf: ExtractedLocalPdf | null = null;
  private activeMode: PdfAiTaskMode = 'summarize';
  private activeOutput = '';
  private activeOutputTitle = '';
  private activeModelName: string | undefined;
  private activeOutputOrigin: 'session' | 'local-note' | 'authenticated-note' =
    'session';
  private activeOutputAccountKey: string | null = null;
  private qaHistory: PdfQaTurn[] = [];
  private activeAbortController: AbortController | null = null;
  private activeOcrAbortController: AbortController | null = null;
  private isStreaming = false;
  private isRunningOcr = false;
  private statusNotice = '';
  private statusKind: 'info' | 'success' | 'error' = 'info';
  private unsubscribeNotes: (() => void) | null = null;

  constructor(options: AiAssistantControllerOptions) {
    this.container = options.container;
    this.notesStore = options.notesStore;
    this.onBackToTools = options.onBackToTools;
    this.locale = detectNimiUiLocale();
  }

  mount(): void {
    this.renderShell();
    this.bindEvents();
    this.unsubscribeNotes = this.notesStore.subscribe(() => {
      this.reconcileActiveOutputAccount();
      this.renderNotesSection();
    });
    this.renderDocumentSummary();
    this.renderModeControls();
    this.renderOutput();
    this.renderNotesSection();
    createIcons({ icons });
  }

  dispose(): void {
    this.cancelActiveAi();
    this.cancelActiveOcr();
    this.unsubscribeNotes?.();
    this.unsubscribeNotes = null;
  }

  private t(key: Parameters<typeof nt>[0]): string {
    return nt(key, this.locale);
  }

  private renderShell(): void {
    const targetOptions = TRANSLATION_TARGETS.map(
      (lang) =>
        `<option value="${escapeHtml(lang)}">${escapeHtml(lang)}</option>`
    ).join('');
    const ocrLangOptions = OCR_LANGUAGE_PRESETS.map(
      (preset, idx) =>
        `<option value="${idx}">${escapeHtml(preset.label)}</option>`
    ).join('');

    this.container.innerHTML = `
      <div class="space-y-6">
        <!-- Header & Declared Nimi Model Pills -->
        <div class="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-5 border-b border-gray-800">
          <div class="space-y-1.5">
            <button
              id="nimi-ai-back-btn"
              type="button"
              class="inline-flex items-center gap-1.5 text-sm font-semibold text-indigo-300 hover:text-indigo-200 transition-colors cursor-pointer"
            >
              <i data-lucide="arrow-left" class="w-4 h-4"></i>
              <span>${escapeHtml(this.t('backToAllTools'))}</span>
            </button>
            <h1 class="text-2xl md:text-3xl font-bold text-white flex items-center gap-2.5">
              <i data-lucide="sparkles" class="w-6 h-6 text-indigo-400"></i>
              <span>${escapeHtml(this.t('assistantTitle'))}</span>
            </h1>
            <p class="text-sm text-gray-400 max-w-2xl">
              ${escapeHtml(this.t('assistantSubtitle'))}
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-3">
            <div class="flex items-center gap-2 bg-gray-800/80 border border-gray-700 rounded-xl px-3 py-2">
              <span class="text-xs font-medium text-gray-400">${escapeHtml(this.t('modelMainLabel'))}</span>
              <nimi-model-pill slot-id="main"></nimi-model-pill>
            </div>
            <div class="flex items-center gap-2 bg-gray-800/80 border border-gray-700 rounded-xl px-3 py-2">
              <span class="text-xs font-medium text-gray-400">${escapeHtml(this.t('modelOcrLabel'))}</span>
              <nimi-model-pill slot-id="ocr"></nimi-model-pill>
            </div>
          </div>
        </div>

        <!-- Status Banner -->
        <div
          id="nimi-ai-status-banner"
          class="hidden rounded-xl px-4 py-3 text-sm border"
          role="status"
        ></div>

        <!-- Main Workspace Grid -->
        <div class="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <!-- Left Column: Local PDF Input, OCR & Action Controls -->
          <div class="lg:col-span-5 space-y-5">
            <!-- PDF Drop Zone -->
            <div class="bg-gray-800/90 border border-gray-700 rounded-2xl p-5 space-y-4">
              <div
                id="nimi-pdf-drop-zone"
                class="relative flex flex-col items-center justify-center w-full min-h-[140px] border-2 border-dashed border-gray-600 hover:border-indigo-400 rounded-xl cursor-pointer bg-gray-900/80 hover:bg-gray-900 transition-colors p-4 text-center"
              >
                <i data-lucide="file-text" class="w-8 h-8 text-indigo-400 mb-2"></i>
                <p class="text-sm font-medium text-gray-200">
                  ${escapeHtml(this.t('dropPdfTitle'))}
                </p>
                <p class="text-xs text-gray-400 mt-1 max-w-sm">
                  ${escapeHtml(this.t('dropPdfHint'))}
                </p>
                <input
                  id="nimi-pdf-file-input"
                  type="file"
                  accept="application/pdf,.pdf"
                  class="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                />
              </div>

              <!-- Loaded Document Info -->
              <div id="nimi-pdf-summary" class="hidden space-y-3"></div>
            </div>

            <!-- Page Range & Optional Nimi OCR -->
            <div
              id="nimi-pdf-prep-card"
              class="hidden bg-gray-800/90 border border-gray-700 rounded-2xl p-5 space-y-4"
            >
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    for="nimi-page-range-input"
                    class="block text-xs font-medium text-gray-300 mb-1"
                  >
                    ${escapeHtml(this.t('pageRangeLabel'))}
                  </label>
                  <input
                    id="nimi-page-range-input"
                    type="text"
                    class="w-full rounded-lg bg-gray-900 border border-gray-700 px-3 py-2 text-sm text-white placeholder-gray-500 focus:border-indigo-500 focus:outline-none"
                    placeholder="${escapeHtml(this.t('pageRangePlaceholder'))}"
                  />
                </div>
                <div>
                  <label
                    for="nimi-ocr-lang-select"
                    class="block text-xs font-medium text-gray-300 mb-1"
                  >
                    ${escapeHtml(this.t('ocrLanguagesLabel'))}
                  </label>
                  <select
                    id="nimi-ocr-lang-select"
                    class="w-full rounded-lg bg-gray-900 border border-gray-700 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
                  >
                    ${ocrLangOptions}
                  </select>
                </div>
              </div>

              <div class="flex flex-wrap items-center gap-2">
                <button
                  id="nimi-run-ocr-btn"
                  type="button"
                  class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-semibold bg-amber-600/90 hover:bg-amber-500 text-white transition-colors cursor-pointer disabled:opacity-50"
                >
                  <i data-lucide="scan-text" class="w-4 h-4"></i>
                  <span id="nimi-run-ocr-label">${escapeHtml(this.t('runNimiOcr'))}</span>
                </button>
                <button
                  id="nimi-cancel-ocr-btn"
                  type="button"
                  class="hidden inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-gray-700 hover:bg-gray-600 text-gray-200 transition-colors cursor-pointer"
                >
                  <i data-lucide="square" class="w-3.5 h-3.5"></i>
                  <span>${escapeHtml(this.t('stopGeneration'))}</span>
                </button>
                <span id="nimi-ocr-progress-text" class="text-xs text-amber-300"></span>
              </div>

              <details class="rounded-lg bg-gray-900/70 border border-gray-700/80 p-3">
                <summary class="text-xs font-medium text-gray-300 cursor-pointer select-none">
                  ${escapeHtml(this.t('previewExtractedText'))}
                </summary>
                <pre
                  id="nimi-extracted-preview"
                  class="mt-2 max-h-48 overflow-y-auto whitespace-pre-wrap text-xs text-gray-400 font-mono leading-relaxed"
                ></pre>
              </details>
            </div>

            <!-- AI Action Selector & Prompt -->
            <div class="bg-gray-800/90 border border-gray-700 rounded-2xl p-5 space-y-4">
              <div
                id="nimi-mode-tabs"
                class="grid grid-cols-2 gap-2"
                role="tablist"
              >
                <button type="button" data-mode="summarize" class="nimi-mode-tab px-3 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer">
                  ${escapeHtml(this.t('modeSummarize'))}
                </button>
                <button type="button" data-mode="extract" class="nimi-mode-tab px-3 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer">
                  ${escapeHtml(this.t('modeExtract'))}
                </button>
                <button type="button" data-mode="translate" class="nimi-mode-tab px-3 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer">
                  ${escapeHtml(this.t('modeTranslate'))}
                </button>
                <button type="button" data-mode="qa" class="nimi-mode-tab px-3 py-2 rounded-lg text-xs font-semibold border transition-colors cursor-pointer">
                  ${escapeHtml(this.t('modeQa'))}
                </button>
              </div>

              <!-- Translate Target Language -->
              <div id="nimi-translate-options" class="hidden">
                <label
                  for="nimi-translate-target"
                  class="block text-xs font-medium text-gray-300 mb-1"
                >
                  ${escapeHtml(this.t('translateTargetLabel'))}
                </label>
                <select
                  id="nimi-translate-target"
                  class="w-full rounded-lg bg-gray-900 border border-gray-700 px-3 py-2 text-sm text-white focus:border-indigo-500 focus:outline-none"
                >
                  ${targetOptions}
                </select>
              </div>

              <!-- Q&A Input -->
              <div id="nimi-qa-options" class="hidden space-y-2">
                <textarea
                  id="nimi-qa-input"
                  rows="3"
                  class="w-full rounded-lg bg-gray-900 border border-gray-700 px-3 py-2 text-sm text-white placeholder-gray-500 focus:border-indigo-500 focus:outline-none resize-y"
                  placeholder="${escapeHtml(this.t('qaPlaceholder'))}"
                ></textarea>
                <div id="nimi-qa-history-bar" class="hidden flex items-center justify-between text-xs text-gray-400">
                  <span id="nimi-qa-turn-count"></span>
                  <button
                    id="nimi-clear-qa-btn"
                    type="button"
                    class="text-indigo-300 hover:text-indigo-200 cursor-pointer"
                  >
                    ${escapeHtml(this.t('clearQaHistory'))}
                  </button>
                </div>
              </div>

              <!-- Optional Extra Instructions -->
              <div>
                <label
                  for="nimi-custom-instruction"
                  class="block text-xs font-medium text-gray-300 mb-1"
                >
                  ${escapeHtml(this.t('customInstructionLabel'))}
                </label>
                <input
                  id="nimi-custom-instruction"
                  type="text"
                  class="w-full rounded-lg bg-gray-900 border border-gray-700 px-3 py-2 text-sm text-white placeholder-gray-500 focus:border-indigo-500 focus:outline-none"
                  placeholder="${escapeHtml(this.t('customInstructionPlaceholder'))}"
                />
              </div>

              <!-- Action Buttons -->
              <div class="flex items-center gap-2.5 pt-1">
                <button
                  id="nimi-run-ai-btn"
                  type="button"
                  class="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow transition-colors cursor-pointer disabled:opacity-50"
                >
                  <i data-lucide="sparkles" class="w-4 h-4"></i>
                  <span id="nimi-run-ai-label">${escapeHtml(this.t('runAi'))}</span>
                </button>
                <button
                  id="nimi-stop-ai-btn"
                  type="button"
                  class="hidden inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-semibold bg-rose-600 hover:bg-rose-500 text-white transition-colors cursor-pointer"
                >
                  <i data-lucide="square" class="w-4 h-4"></i>
                  <span>${escapeHtml(this.t('stopGeneration'))}</span>
                </button>
              </div>
            </div>
          </div>

          <!-- Right Column: Streaming Output & Saved Analysis Notes -->
          <div class="lg:col-span-7 space-y-5">
            <!-- Output Viewer Card -->
            <div class="bg-gray-800/90 border border-gray-700 rounded-2xl overflow-hidden flex flex-col">
              <div class="px-5 py-3.5 border-b border-gray-700 flex flex-wrap items-center justify-between gap-2 bg-gray-900/60">
                <div class="flex items-center gap-2">
                  <h2 id="nimi-output-heading" class="text-sm font-bold text-white">
                    ${escapeHtml(this.t('outputTitle'))}
                  </h2>
                  <span id="nimi-output-meta" class="text-xs text-gray-400"></span>
                </div>
                <div class="flex flex-wrap items-center gap-1.5">
                  <button
                    id="nimi-copy-output-btn"
                    type="button"
                    class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 cursor-pointer disabled:opacity-40"
                    disabled
                  >
                    <i data-lucide="copy" class="w-3.5 h-3.5"></i>
                    <span id="nimi-copy-label">${escapeHtml(this.t('copyOutput'))}</span>
                  </button>
                  <button
                    id="nimi-export-md-btn"
                    type="button"
                    class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 cursor-pointer disabled:opacity-40"
                    disabled
                  >
                    <i data-lucide="download" class="w-3.5 h-3.5"></i>
                    <span>${escapeHtml(this.t('exportMd'))}</span>
                  </button>
                  <button
                    id="nimi-export-txt-btn"
                    type="button"
                    class="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-gray-800 hover:bg-gray-700 text-gray-200 border border-gray-700 cursor-pointer disabled:opacity-40"
                    disabled
                  >
                    <i data-lucide="file-text" class="w-3.5 h-3.5"></i>
                    <span>${escapeHtml(this.t('exportTxt'))}</span>
                  </button>
                  <button
                    id="nimi-save-note-btn"
                    type="button"
                    class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600/90 hover:bg-emerald-500 text-white cursor-pointer disabled:opacity-40"
                    disabled
                  >
                    <i data-lucide="bookmark-plus" class="w-3.5 h-3.5"></i>
                    <span>${escapeHtml(this.t('saveNote'))}</span>
                  </button>
                </div>
              </div>

              <div
                id="nimi-output-body"
                class="p-5 min-h-[280px] max-h-[540px] overflow-y-auto text-sm text-gray-200 leading-relaxed space-y-3"
              ></div>
            </div>

            <!-- Saved Notes Panel -->
            <div class="bg-gray-800/90 border border-gray-700 rounded-2xl p-5 space-y-4">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <h2 class="text-sm font-bold text-white">
                  ${escapeHtml(this.t('notesHeading'))}
                </h2>
                <button
                  id="nimi-open-notes-btn"
                  type="button"
                  class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-gray-900 hover:bg-gray-700 text-gray-200 border border-gray-700 transition-colors cursor-pointer"
                >
                  <i data-lucide="folder-open" class="w-3.5 h-3.5"></i>
                  <span>${escapeHtml(this.t('openFromNimiPc'))}</span>
                </button>
              </div>

              <div id="nimi-notes-list" class="space-y-2"></div>
            </div>
          </div>
        </div>
      </div>
    `;
  }

  private bindEvents(): void {
    this.byId('nimi-ai-back-btn')?.addEventListener('click', () => {
      this.onBackToTools();
    });

    const fileInput = this.byId<HTMLInputElement>('nimi-pdf-file-input');
    const dropZone = this.byId('nimi-pdf-drop-zone');

    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) void this.handlePdfSelected(file);
      fileInput.value = '';
    });

    dropZone?.addEventListener('dragover', (event) => {
      event.preventDefault();
      dropZone.classList.add('border-indigo-400', 'bg-gray-800');
    });
    dropZone?.addEventListener('dragleave', () => {
      dropZone.classList.remove('border-indigo-400', 'bg-gray-800');
    });
    dropZone?.addEventListener('drop', (event) => {
      event.preventDefault();
      dropZone.classList.remove('border-indigo-400', 'bg-gray-800');
      const file = event.dataTransfer?.files?.[0];
      if (file) void this.handlePdfSelected(file);
    });

    this.container
      .querySelectorAll<HTMLButtonElement>('.nimi-mode-tab')
      .forEach((btn) => {
        btn.addEventListener('click', () => {
          const mode = btn.dataset.mode as PdfAiTaskMode | undefined;
          if (!mode) return;
          this.activeMode = mode;
          this.renderModeControls();
        });
      });

    this.byId('nimi-clear-qa-btn')?.addEventListener('click', () => {
      this.qaHistory = [];
      this.renderModeControls();
    });

    this.byId('nimi-run-ocr-btn')?.addEventListener('click', () => {
      void this.handleRunOcr();
    });
    this.byId('nimi-cancel-ocr-btn')?.addEventListener('click', () => {
      this.cancelActiveOcr();
    });

    this.byId('nimi-run-ai-btn')?.addEventListener('click', () => {
      void this.handleRunAi();
    });
    this.byId('nimi-stop-ai-btn')?.addEventListener('click', () => {
      this.cancelActiveAi();
    });

    this.byId('nimi-copy-output-btn')?.addEventListener('click', () => {
      void this.handleCopyOutput();
    });
    this.byId('nimi-export-md-btn')?.addEventListener('click', () => {
      this.handleExportOutput('md');
    });
    this.byId('nimi-export-txt-btn')?.addEventListener('click', () => {
      this.handleExportOutput('txt');
    });
    this.byId('nimi-save-note-btn')?.addEventListener('click', () => {
      void this.handleSaveNote();
    });

    this.byId('nimi-open-notes-btn')?.addEventListener('click', () => {
      void this.handleOpenNotesFromNimiPc();
    });
  }

  private byId<T extends HTMLElement = HTMLElement>(id: string): T | null {
    return this.container.querySelector<T>(`#${id}`);
  }

  private showStatus(
    message: string,
    kind: 'info' | 'success' | 'error' = 'info'
  ): void {
    this.statusNotice = message;
    this.statusKind = kind;
    const banner = this.byId('nimi-ai-status-banner');
    if (!banner) return;
    if (!message) {
      banner.classList.add('hidden');
      banner.textContent = '';
      return;
    }
    banner.className =
      kind === 'error'
        ? 'rounded-xl px-4 py-3 text-sm border border-rose-500/40 bg-rose-950/40 text-rose-200'
        : kind === 'success'
          ? 'rounded-xl px-4 py-3 text-sm border border-emerald-500/40 bg-emerald-950/40 text-emerald-200'
          : 'rounded-xl px-4 py-3 text-sm border border-indigo-500/40 bg-indigo-950/40 text-indigo-200';
    banner.textContent = message;
  }

  private async handlePdfSelected(file: File): Promise<void> {
    if (
      file.type !== 'application/pdf' &&
      !file.name.toLowerCase().endsWith('.pdf')
    ) {
      this.showStatus('Please select a valid PDF file.', 'error');
      return;
    }

    this.cancelActiveAi();
    this.cancelActiveOcr();
    this.showStatus(this.t('extractingPdf'), 'info');

    try {
      const extracted = await extractLocalPdfText(file, (current, total) => {
        this.showStatus(
          `${this.t('extractingPdf')} (${current}/${total})`,
          'info'
        );
      });
      if (!extracted) {
        this.showStatus('', 'info');
        return;
      }
      this.activePdf = extracted;
      this.qaHistory = [];
      this.showStatus('', 'info');
      this.renderDocumentSummary();
      this.renderModeControls();
    } catch (error) {
      this.showStatus(
        error instanceof Error ? error.message : 'Failed to extract PDF text.',
        'error'
      );
    }
  }

  private renderDocumentSummary(): void {
    const summaryEl = this.byId('nimi-pdf-summary');
    const prepCard = this.byId('nimi-pdf-prep-card');
    const previewEl = this.byId('nimi-extracted-preview');
    const ocrLabel = this.byId('nimi-run-ocr-label');
    if (!summaryEl || !prepCard) return;

    if (!this.activePdf) {
      summaryEl.classList.add('hidden');
      summaryEl.innerHTML = '';
      prepCard.classList.add('hidden');
      return;
    }

    const pdf = this.activePdf;
    const scannedCount = pdf.scannedPages.length;
    summaryEl.classList.remove('hidden');
    prepCard.classList.remove('hidden');

    summaryEl.innerHTML = `
      <div class="flex items-start justify-between gap-3 rounded-xl bg-gray-900 border border-gray-700 p-3.5">
        <div class="min-w-0">
          <p class="text-sm font-semibold text-white truncate">${escapeHtml(pdf.fileName)}</p>
          <p class="text-xs text-gray-400 mt-0.5">
            ${escapeHtml(formatBytes(pdf.fileSize))} &middot; ${pdf.pageCount} ${escapeHtml(this.t('pagesLabel'))} &middot; ${pdf.totalChars.toLocaleString()} ${escapeHtml(this.t('charsLabel'))}
          </p>
          ${
            scannedCount > 0
              ? `<p class="text-xs text-amber-300 mt-1.5 flex items-center gap-1">
                   <i data-lucide="alert-triangle" class="w-3.5 h-3.5 flex-shrink-0"></i>
                   <span>${scannedCount} ${escapeHtml(this.t('scannedPagesDetected'))}</span>
                 </p>`
              : ''
          }
        </div>
        <button
          id="nimi-clear-pdf-btn"
          type="button"
          class="text-xs text-gray-400 hover:text-rose-300 px-2 py-1 rounded-md hover:bg-gray-800 cursor-pointer flex-shrink-0"
        >
          ${escapeHtml(this.t('clearPdf'))}
        </button>
      </div>
    `;

    this.byId('nimi-clear-pdf-btn')?.addEventListener('click', () => {
      this.cancelActiveAi();
      this.cancelActiveOcr();
      this.activePdf = null;
      this.qaHistory = [];
      this.renderDocumentSummary();
      this.renderModeControls();
    });

    if (ocrLabel) {
      ocrLabel.textContent =
        scannedCount > 0 ? this.t('runNimiOcr') : this.t('runNimiOcrAll');
    }

    if (previewEl) {
      const sample = pdf.pages
        .map((p) => `[Page ${p.pageNumber}]\n${p.text || '(no embedded text)'}`)
        .join('\n\n')
        .slice(0, 8000);
      previewEl.textContent = sample;
    }

    createIcons({ icons });
  }

  private renderModeControls(): void {
    this.container
      .querySelectorAll<HTMLButtonElement>('.nimi-mode-tab')
      .forEach((btn) => {
        const active = btn.dataset.mode === this.activeMode;
        btn.className = active
          ? 'nimi-mode-tab px-3 py-2 rounded-lg text-xs font-semibold border border-indigo-400 bg-indigo-600 text-white transition-colors cursor-pointer'
          : 'nimi-mode-tab px-3 py-2 rounded-lg text-xs font-semibold border border-gray-700 bg-gray-900 text-gray-300 hover:bg-gray-700 transition-colors cursor-pointer';
      });

    this.byId('nimi-translate-options')?.classList.toggle(
      'hidden',
      this.activeMode !== 'translate'
    );
    this.byId('nimi-qa-options')?.classList.toggle(
      'hidden',
      this.activeMode !== 'qa'
    );

    const qaBar = this.byId('nimi-qa-history-bar');
    const qaCount = this.byId('nimi-qa-turn-count');
    if (qaBar && qaCount) {
      const turnPairs = Math.floor(this.qaHistory.length / 2);
      qaBar.classList.toggle('hidden', turnPairs === 0);
      qaCount.textContent = `${this.t('qaHistoryTitle')}: ${turnPairs}`;
    }

    const runLabel = this.byId('nimi-run-ai-label');
    if (runLabel) {
      runLabel.textContent =
        this.activeMode === 'qa' ? this.t('askQuestion') : this.t('runAi');
    }

    const runBtn = this.byId<HTMLButtonElement>('nimi-run-ai-btn');
    const stopBtn = this.byId('nimi-stop-ai-btn');
    if (runBtn) {
      runBtn.disabled = this.isStreaming || this.isRunningOcr;
    }
    stopBtn?.classList.toggle('hidden', !this.isStreaming);
  }

  private getSelectedPages() {
    if (!this.activePdf) return [];
    const rangeInput = this.byId<HTMLInputElement>('nimi-page-range-input');
    const selectedNumbers = parsePageRange(
      rangeInput?.value ?? '',
      this.activePdf.pageCount
    );
    const numSet = new Set(selectedNumbers);
    return this.activePdf.pages.filter((page) => numSet.has(page.pageNumber));
  }

  private async handleRunOcr(): Promise<void> {
    if (!this.activePdf || this.isRunningOcr) return;

    const selectedPages = this.getSelectedPages();
    const targetPages =
      this.activePdf.scannedPages.length > 0
        ? selectedPages.filter((page) => page.likelyScanned)
        : selectedPages;
    const pagesToOcr =
      targetPages.length > 0 ? targetPages : selectedPages.slice(0, 10);

    if (pagesToOcr.length === 0) return;

    const langSelect = this.byId<HTMLSelectElement>('nimi-ocr-lang-select');
    const presetIdx = Number(langSelect?.value ?? 0);
    const languages = OCR_LANGUAGE_PRESETS[presetIdx]?.codes ?? ['en', 'zh'];

    const abortController = new AbortController();
    this.activeOcrAbortController = abortController;
    this.isRunningOcr = true;
    this.updateOcrUi(true, `${this.t('ocrRunning')} (0/${pagesToOcr.length})`);
    this.showStatus('', 'info');

    try {
      const renderedInputs = [];
      for (let i = 0; i < pagesToOcr.length; i += 1) {
        if (abortController.signal.aborted) break;
        const page = pagesToOcr[i];
        this.updateOcrUi(
          true,
          `Rendering page ${page.pageNumber} (${i + 1}/${pagesToOcr.length})…`
        );
        const pngBytes = await renderPdfPageToPng(
          this.activePdf.pdfBytes,
          page.pageNumber
        );
        renderedInputs.push({ pageNumber: page.pageNumber, pngBytes });
      }

      if (abortController.signal.aborted) {
        this.showStatus(this.t('ocrCancelled'), 'info');
        return;
      }

      const result = await runNimiDocumentOcr({
        pages: renderedInputs,
        languages,
        signal: abortController.signal,
        onPageProgress: (done, total, pageNumber) => {
          this.updateOcrUi(
            true,
            `${this.t('ocrRunning')} (${done}/${total}, p.${pageNumber})`
          );
        },
      });

      if (result.status === 'connection-required') {
        // Nimi Center drawer handles the prompt; return silently with zero redundant banner.
        return;
      }
      if (result.status === 'cancelled') {
        this.showStatus(this.t('ocrCancelled'), 'info');
        return;
      }
      if (result.status === 'failed') {
        this.showStatus(result.message, 'error');
        return;
      }

      // Merge OCR text into activePdf pages
      const ocrByPage = new Map(
        result.pages.map((entry) => [entry.pageNumber, entry.text])
      );
      let totalChars = 0;
      const remainingScanned: number[] = [];
      for (let i = 0; i < this.activePdf.pages.length; i += 1) {
        const existing = this.activePdf.pages[i];
        const ocrText = ocrByPage.get(existing.pageNumber);
        const mergedText = ocrText?.trim() ? ocrText.trim() : existing.text;
        const charCount = mergedText.length;
        const likelyScanned = charCount < 25;
        if (likelyScanned) remainingScanned.push(existing.pageNumber);
        totalChars += charCount;
        this.activePdf.pages[i] = {
          pageNumber: existing.pageNumber,
          text: mergedText,
          charCount,
          likelyScanned,
        };
      }
      this.activePdf = {
        ...this.activePdf,
        totalChars,
        scannedPages: remainingScanned,
      };
      this.renderDocumentSummary();
      this.showStatus(this.t('ocrCompleted'), 'success');
    } catch (error) {
      this.showStatus(
        error instanceof Error ? error.message : 'OCR failed.',
        'error'
      );
    } finally {
      this.isRunningOcr = false;
      this.activeOcrAbortController = null;
      this.updateOcrUi(false, '');
      this.renderModeControls();
    }
  }

  private updateOcrUi(running: boolean, text: string): void {
    const runBtn = this.byId<HTMLButtonElement>('nimi-run-ocr-btn');
    const cancelBtn = this.byId('nimi-cancel-ocr-btn');
    const progressText = this.byId('nimi-ocr-progress-text');
    if (runBtn) runBtn.disabled = running || this.isStreaming;
    cancelBtn?.classList.toggle('hidden', !running);
    if (progressText) progressText.textContent = text;
  }

  private cancelActiveOcr(): void {
    this.activeOcrAbortController?.abort('user_cancelled');
  }

  private cancelActiveAi(): void {
    this.activeAbortController?.abort('user_cancelled');
  }

  private async handleRunAi(): Promise<void> {
    if (!this.activePdf) {
      this.showStatus(this.t('noFileLoaded'), 'info');
      return;
    }
    if (this.isStreaming) return;

    const selectedPages = this.getSelectedPages();
    const hasAnyText = selectedPages.some((p) => p.text.trim().length > 0);
    if (!hasAnyText) {
      this.showStatus(this.t('emptyDocumentError'), 'error');
      return;
    }

    const targetLanguage = this.byId<HTMLSelectElement>(
      'nimi-translate-target'
    )?.value;
    const qaInput = this.byId<HTMLTextAreaElement>('nimi-qa-input');
    const question = qaInput?.value.trim() || '';
    const customInstruction =
      this.byId<HTMLInputElement>('nimi-custom-instruction')?.value.trim() ||
      '';

    const previousOutput = this.activeOutput;
    const previousOutputTitle = this.activeOutputTitle;
    const previousModelName = this.activeModelName;
    const previousOrigin = this.activeOutputOrigin;
    const previousAccountKey = this.activeOutputAccountKey;
    const previousMeta = this.byId('nimi-output-meta')?.textContent ?? '';

    const abortController = new AbortController();
    this.activeAbortController = abortController;
    this.isStreaming = true;
    this.activeOutput = '';
    this.activeModelName = undefined;
    this.activeOutputOrigin = 'session';
    this.activeOutputAccountKey = null;
    this.activeOutputTitle = this.buildNoteTitle(
      this.activePdf.fileName,
      this.activeMode,
      question
    );
    this.showStatus('', 'info');
    this.renderModeControls();
    this.setOutputMeta(this.t('streamingLabel'));
    this.renderOutput();

    try {
      const result = await streamPdfAiAction({
        mode: this.activeMode,
        fileName: this.activePdf.fileName,
        pages: selectedPages,
        targetLanguage,
        question,
        customInstruction,
        qaHistory: this.activeMode === 'qa' ? this.qaHistory : undefined,
        signal: abortController.signal,
        onDelta: (_delta, accumulated) => {
          this.activeOutput = accumulated;
          this.renderOutput();
        },
      });

      if (result.status === 'connection-required') {
        this.activeOutput = previousOutput;
        this.activeOutputTitle = previousOutputTitle;
        this.activeModelName = previousModelName;
        this.activeOutputOrigin = previousOrigin;
        this.activeOutputAccountKey = previousAccountKey;
        this.setOutputMeta(previousMeta);
        return;
      }

      if (result.status === 'cancelled') {
        this.activeOutput = result.partialText;
        this.setOutputMeta(this.t('cancelledLabel'));
        this.renderOutput();
        return;
      }

      if (result.status === 'failed') {
        this.activeOutput = result.partialText;
        this.setOutputMeta('');
        this.showStatus(result.message, 'error');
        this.renderOutput();
        return;
      }

      this.activeOutput = result.text;
      this.activeModelName = result.modelName;
      if (this.activeMode === 'qa' && question) {
        this.qaHistory = [
          ...this.qaHistory,
          { role: 'user', text: question },
          { role: 'assistant', text: result.text },
        ];
        if (qaInput) qaInput.value = '';
      }

      const tokensLabel = result.usage?.totalTokens
        ? ` · ${result.usage.totalTokens} tok`
        : '';
      this.setOutputMeta(`${this.t('completedLabel')}${tokensLabel}`);
      if (result.truncatedContext) {
        this.showStatus(this.t('truncatedContextNote'), 'info');
      }
      this.renderOutput();
    } finally {
      this.isStreaming = false;
      this.activeAbortController = null;
      this.renderModeControls();
      this.renderOutput();
    }
  }

  private buildNoteTitle(
    fileName: string,
    mode: PdfAiTaskMode,
    question?: string
  ): string {
    const base = fileName.replace(/\.pdf$/i, '');
    if (mode === 'qa' && question) {
      return `${base} — Q: ${question.slice(0, 60)}`;
    }
    const modeName =
      mode === 'summarize'
        ? this.t('modeSummarize')
        : mode === 'extract'
          ? this.t('modeExtract')
          : mode === 'translate'
            ? this.t('modeTranslate')
            : this.t('modeQa');
    return `${base} — ${modeName}`;
  }

  private setOutputMeta(text: string): void {
    const meta = this.byId('nimi-output-meta');
    if (meta) meta.textContent = text;
  }

  private renderOutput(): void {
    const body = this.byId('nimi-output-body');
    const hasContent = this.activeOutput.trim().length > 0;
    const copyBtn = this.byId<HTMLButtonElement>('nimi-copy-output-btn');
    const mdBtn = this.byId<HTMLButtonElement>('nimi-export-md-btn');
    const txtBtn = this.byId<HTMLButtonElement>('nimi-export-txt-btn');
    const saveBtn = this.byId<HTMLButtonElement>('nimi-save-note-btn');

    if (copyBtn) copyBtn.disabled = !hasContent;
    if (mdBtn) mdBtn.disabled = !hasContent;
    if (txtBtn) txtBtn.disabled = !hasContent;
    if (saveBtn) saveBtn.disabled = !hasContent || this.isStreaming;

    if (!body) return;
    if (!hasContent) {
      body.innerHTML = `<p class="text-gray-500 italic">${escapeHtml(this.t('outputEmpty'))}</p>`;
      return;
    }

    const renderedHtml = DOMPurify.sanitize(
      marked.parse(this.activeOutput, { async: false }) as string
    );
    body.innerHTML = `<div class="prose prose-invert prose-sm max-w-none break-words">${renderedHtml}</div>`;
    if (this.isStreaming) {
      body.scrollTop = body.scrollHeight;
    }
  }

  private async handleCopyOutput(): Promise<void> {
    if (!this.activeOutput) return;
    try {
      await navigator.clipboard.writeText(this.activeOutput);
      const label = this.byId('nimi-copy-label');
      if (label) {
        label.textContent = this.t('copiedOutput');
        window.setTimeout(() => {
          if (label) label.textContent = this.t('copyOutput');
        }, 1600);
      }
    } catch {
      this.showStatus('Clipboard copy failed.', 'error');
    }
  }

  private handleExportOutput(ext: 'md' | 'txt'): void {
    if (!this.activeOutput) return;
    const safeStem = (
      this.activePdf?.fileName.replace(/\.pdf$/i, '') || 'bentopdf-analysis'
    ).replace(/[^a-z0-9._-]+/gi, '-');
    const mime =
      ext === 'md' ? 'text/markdown;charset=utf-8' : 'text/plain;charset=utf-8';
    const content =
      ext === 'md' && this.activeOutputTitle
        ? `# ${this.activeOutputTitle}\n\n${this.activeOutput}\n`
        : this.activeOutput;
    downloadFile(
      new Blob([content], { type: mime }),
      `${safeStem}-${this.activeMode}.${ext}`
    );
  }

  private async handleSaveNote(): Promise<void> {
    if (!this.activeOutput.trim()) return;
    try {
      if (
        !this.notesStore.hasLiveScope() &&
        this.notesStore.isRetainedAccount()
      ) {
        const guard = await guardNimiRuntime({
          feature: 'Save PDF Analysis Note',
          action: 'storage',
        });
        if (isNimiConnectionRequiredResult(guard)) {
          return;
        }
        if (!guard.ok) {
          this.showStatus('Nimi storage unavailable.', 'error');
          return;
        }
        const previousViewKey = this.notesStore.getSnapshot().viewKey;
        const stableViewKey = getShellStableViewKey();
        if (!stableViewKey) {
          this.showStatus('Nimi storage unavailable.', 'error');
          return;
        }
        await this.notesStore.setScope(guard.scope, stableViewKey, {
          retained: stableViewKey === previousViewKey,
          reason: 'connected',
        });
        if (!this.activeOutput.trim()) {
          return;
        }
      }

      const result = await this.notesStore.saveNote({
        fileName: this.activePdf?.fileName || 'PDF Analysis',
        pageCount: this.activePdf?.pageCount || 1,
        mode: this.activeMode,
        title:
          this.activeOutputTitle ||
          this.buildNoteTitle(
            this.activePdf?.fileName || 'PDF',
            this.activeMode
          ),
        content: this.activeOutput,
        modelName: this.activeModelName,
      });
      this.showStatus(
        result.savedTo === 'connected'
          ? this.t('savedToNimiPc')
          : this.t('savedLocally'),
        'success'
      );
    } catch (error) {
      this.showStatus(
        error instanceof Error ? error.message : 'Failed to save note.',
        'error'
      );
    }
  }

  private async handleOpenNotesFromNimiPc(): Promise<void> {
    const guard = await guardNimiRuntime({
      feature: 'Open Saved PDF Notes',
      action: 'storage',
    });
    if (isNimiConnectionRequiredResult(guard)) {
      return;
    }
    if (!guard.ok) {
      this.showStatus('Nimi storage unavailable.', 'error');
      return;
    }
    const previousViewKey = this.notesStore.getSnapshot().viewKey;
    const stableViewKey = getShellStableViewKey();
    if (!stableViewKey) {
      this.showStatus('Nimi storage unavailable.', 'error');
      return;
    }
    await this.notesStore.setScope(guard.scope, stableViewKey, {
      retained: stableViewKey === previousViewKey,
      reason: 'connected',
    });
  }

  private async handleDeleteNote(noteId: string): Promise<void> {
    try {
      if (
        !this.notesStore.hasLiveScope() &&
        this.notesStore.isRetainedAccount()
      ) {
        const guard = await guardNimiRuntime({
          feature: 'Delete Saved PDF Note',
          action: 'storage',
        });
        if (isNimiConnectionRequiredResult(guard)) {
          return;
        }
        if (!guard.ok) {
          this.showStatus('Nimi storage unavailable.', 'error');
          return;
        }
        const previousViewKey = this.notesStore.getSnapshot().viewKey;
        const stableViewKey = getShellStableViewKey();
        if (!stableViewKey) {
          this.showStatus('Nimi storage unavailable.', 'error');
          return;
        }
        await this.notesStore.setScope(guard.scope, stableViewKey, {
          retained: stableViewKey === previousViewKey,
          reason: 'connected',
        });
        if (previousViewKey !== null && stableViewKey !== previousViewKey) {
          return;
        }
      }
      await this.notesStore.deleteNote(noteId);
    } catch (error) {
      this.showStatus(
        error instanceof Error ? error.message : 'Failed to delete note.',
        'error'
      );
    }
  }

  private reconcileActiveOutputAccount(): void {
    if (this.activeOutputOrigin !== 'authenticated-note') {
      return;
    }
    const snapshot = this.notesStore.getSnapshot();
    const sameAccount =
      (snapshot.mode === 'connected' || snapshot.mode === 'retained') &&
      snapshot.viewKey !== null &&
      snapshot.viewKey === this.activeOutputAccountKey;
    if (!sameAccount) {
      this.activeOutput = '';
      this.activeOutputTitle = '';
      this.activeModelName = undefined;
      this.activeOutputOrigin = 'session';
      this.activeOutputAccountKey = null;
      this.setOutputMeta('');
      this.renderOutput();
    }
  }

  private renderNotesSection(): void {
    const snapshot = this.notesStore.getSnapshot();
    const listEl = this.byId('nimi-notes-list');
    if (!listEl) return;
    if (snapshot.notes.length === 0) {
      listEl.innerHTML = `<p class="text-xs text-gray-500">${escapeHtml(this.t('notesEmpty'))}</p>`;
      return;
    }

    listEl.innerHTML = '';
    for (const note of snapshot.notes) {
      listEl.appendChild(this.createNoteRow(note));
    }
    createIcons({ icons });
  }

  private createNoteRow(note: PdfAnalysisNote): HTMLElement {
    const row = document.createElement('div');
    row.className =
      'flex items-center justify-between gap-3 rounded-xl bg-gray-900 border border-gray-700/80 px-3.5 py-2.5 hover:border-gray-600 transition-colors';

    const info = document.createElement('div');
    info.className = 'min-w-0 flex-1';

    const title = document.createElement('p');
    title.className = 'text-sm font-medium text-white truncate';
    title.textContent = note.title;

    const meta = document.createElement('p');
    meta.className = 'text-xs text-gray-400 truncate';
    const dateLabel = new Date(note.updatedAt).toLocaleString();
    meta.textContent = `${note.fileName} · ${note.pageCount}p · ${dateLabel}`;

    info.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'flex items-center gap-1.5 flex-shrink-0';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className =
      'px-2.5 py-1 rounded-lg text-xs font-medium bg-gray-800 hover:bg-indigo-600 text-gray-200 hover:text-white transition-colors cursor-pointer';
    openBtn.textContent = this.t('openNote');
    openBtn.addEventListener('click', () => {
      const snapshot = this.notesStore.getSnapshot();
      this.activeOutput = note.content;
      this.activeOutputTitle = note.title;
      this.activeMode = note.mode;
      this.activeModelName = note.modelName;
      this.activeOutputOrigin =
        snapshot.mode === 'local' ? 'local-note' : 'authenticated-note';
      this.activeOutputAccountKey =
        snapshot.mode === 'local' ? null : snapshot.viewKey;
      this.setOutputMeta(`${note.fileName} · ${dateLabel}`);
      this.renderModeControls();
      this.renderOutput();
    });

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className =
      'px-2 py-1 rounded-lg text-xs font-medium text-gray-400 hover:text-rose-300 hover:bg-gray-800 transition-colors cursor-pointer';
    delBtn.textContent = this.t('deleteNote');
    delBtn.addEventListener('click', () => {
      void this.handleDeleteNote(note.id);
    });

    actions.append(openBtn, delBtn);
    row.append(info, actions);
    return row;
  }
}
