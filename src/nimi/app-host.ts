import { createIcons, icons } from 'lucide';
import { loadToolView } from 'virtual:bentopdf-tool-views';

import { NimiAiAssistantController } from './ai-assistant-view.js';
import { detectNimiUiLocale, nt } from './i18n.js';
import { PdfNotesStore } from './notes-storage.js';
import { observeNimiShellPassive } from './runtime-bridge.js';

const notesStore = new PdfNotesStore();
let aiController: NimiAiAssistantController | null = null;

function homePathUrl(): string {
  // Always keep current pathname (`/` in dev/web, `/index.html` in installed managed-web)
  // so top-level navigation strictly stays on the verified entry document.
  return window.location.pathname || './';
}

function getRequestedToolId(): string | null {
  const params = new URLSearchParams(window.location.search);
  const raw = params.get('tool')?.trim();
  if (!raw || !/^[a-z0-9-]+$/i.test(raw)) return null;
  return raw;
}

function localizeStaticChrome(): void {
  const locale = detectNimiUiLocale();
  const pairs: Array<[string, Parameters<typeof nt>[0]]> = [
    ['nimi-nav-tools-btn', 'navAllTools'],
    ['nimi-spotlight-kicker', 'spotlightKicker'],
    ['nimi-spotlight-title', 'spotlightTitle'],
    ['nimi-spotlight-desc', 'spotlightDesc'],
    ['nimi-spotlight-cta', 'spotlightCta'],
  ];
  for (const [id, key] of pairs) {
    const el = document.getElementById(id);
    if (el) el.textContent = nt(key, locale);
  }
  const navAiSpan = document.querySelector('#nimi-nav-ai-btn span');
  if (navAiSpan) navAiSpan.textContent = nt('navAiAssistant', locale);
}

function setActiveHeaderButton(mode: 'home' | 'ai' | 'tool'): void {
  const toolsBtn = document.getElementById('nimi-nav-tools-btn');
  const aiBtn = document.getElementById('nimi-nav-ai-btn');
  if (toolsBtn) {
    toolsBtn.className =
      mode === 'home'
        ? 'px-3 py-1.5 rounded-lg text-sm font-semibold text-white bg-gray-800 transition-colors cursor-pointer'
        : 'px-3 py-1.5 rounded-lg text-sm font-medium text-gray-300 hover:text-white hover:bg-gray-800 transition-colors cursor-pointer';
  }
  if (aiBtn) {
    aiBtn.className =
      mode === 'ai'
        ? 'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-semibold bg-indigo-500 text-white ring-2 ring-indigo-300/60 shadow-sm transition-colors cursor-pointer'
        : 'inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-sm font-semibold bg-indigo-600 hover:bg-indigo-500 text-white shadow-sm transition-colors cursor-pointer';
  }
}

function ensureAiControllerMounted(): void {
  if (aiController) return;
  const container = document.getElementById('ai-assistant-view');
  if (!container) return;
  aiController = new NimiAiAssistantController({
    container,
    notesStore,
    onBackToTools: () => showHomeView(true),
  });
  aiController.mount();
}

function showAiAssistantView(updateHistory = true): void {
  const homeRoot = document.getElementById('home-shell-root');
  const aiView = document.getElementById('ai-assistant-view');
  const toolHost = document.getElementById('tool-page-host');
  if (!aiView) return;

  ensureAiControllerMounted();
  homeRoot?.classList.add('hidden');
  toolHost?.classList.add('hidden');
  aiView.classList.remove('hidden');
  setActiveHeaderButton('ai');
  document.title = `BentoPDF — ${nt('assistantTitle')}`;

  if (updateHistory) {
    window.history.replaceState(null, '', `${homePathUrl()}?tool=ai-assistant`);
  }
  window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
}

function showHomeView(updateHistory = true): void {
  const homeRoot = document.getElementById('home-shell-root');
  const aiView = document.getElementById('ai-assistant-view');
  const toolHost = document.getElementById('tool-page-host');

  aiView?.classList.add('hidden');
  toolHost?.classList.add('hidden');
  homeRoot?.classList.remove('hidden');
  setActiveHeaderButton('home');
  document.title = 'BentoPDF — Local PDF Toolkit & Nimi AI Assistant';

  if (updateHistory) {
    window.history.replaceState(null, '', homePathUrl());
  }
  window.scrollTo({ top: 0, behavior: 'instant' as ScrollBehavior });
}

function rewriteInternalToolLinks(root: HTMLElement): void {
  root.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((anchor) => {
    const href = anchor.getAttribute('href')?.trim();
    if (!href) return;
    if (
      href.startsWith('http://') ||
      href.startsWith('https://') ||
      href.startsWith('mailto:') ||
      href.startsWith('#') ||
      href.startsWith('?tool=')
    ) {
      return;
    }
    if (href === '/' || href === './' || href === 'index.html') {
      anchor.setAttribute('href', homePathUrl());
      return;
    }
    const htmlMatch = /^(?:\.?\/)?([a-z0-9-]+)\.html(?:[?#].*)?$/i.exec(href);
    if (htmlMatch) {
      anchor.setAttribute('href', `${homePathUrl()}?tool=${htmlMatch[1]}`);
      return;
    }
    const cleanMatch = /^\/([a-z0-9-]+)\/?$/i.exec(href);
    if (cleanMatch) {
      anchor.setAttribute('href', `${homePathUrl()}?tool=${cleanMatch[1]}`);
    }
  });
}

function injectOcrAiCallout(root: HTMLElement): void {
  const uploader = root.querySelector('#tool-uploader');
  if (!uploader) return;
  const locale = detectNimiUiLocale();
  const callout = document.createElement('div');
  callout.className =
    'mb-5 rounded-xl border border-indigo-500/40 bg-indigo-950/40 p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3';
  callout.innerHTML = `
    <p class="text-xs text-indigo-200 leading-relaxed">${nt('ocrPageCta', locale)}</p>
    <a
      href="${homePathUrl()}?tool=ai-assistant"
      class="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-indigo-600 hover:bg-indigo-500 text-white whitespace-nowrap no-underline transition-colors"
    >
      <i data-lucide="sparkles" class="w-3.5 h-3.5"></i>
      <span>${nt('openInAiAssistant', locale)}</span>
    </a>
  `;
  const heading = uploader.querySelector('h1');
  if (heading?.parentElement) {
    heading.parentElement.insertBefore(callout, heading);
  }
}

async function bootUpstreamTool(toolId: string): Promise<boolean> {
  const view = await loadToolView(toolId);
  if (!view) return false;

  const homeRoot = document.getElementById('home-shell-root');
  const aiView = document.getElementById('ai-assistant-view');
  const toolHost = document.getElementById('tool-page-host');
  if (!toolHost) return false;

  // Clear home shell before mounting tool HTML so shared IDs (#loader-modal, #alert-modal)
  // never duplicate before src/js/ui.ts captures them on import.
  if (homeRoot) homeRoot.innerHTML = '';
  homeRoot?.classList.add('hidden');
  aiView?.classList.add('hidden');
  toolHost.classList.remove('hidden');

  if (view.styles) {
    const styleEl = document.createElement('style');
    styleEl.textContent = view.styles;
    document.head.appendChild(styleEl);
  }
  if (view.bodyClass) {
    document.body.className = view.bodyClass;
  }
  document.title = view.title;
  toolHost.innerHTML = view.html;

  if (toolId === 'ocr-pdf') {
    injectOcrAiCallout(toolHost);
  }

  rewriteInternalToolLinks(toolHost);

  // Capture-phase intercept for #back-to-tools so installed managed-web
  // always navigates to window.location.pathname (index.html), never `/`.
  const backBtn = toolHost.querySelector('#back-to-tools');
  backBtn?.addEventListener(
    'click',
    (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      window.location.href = homePathUrl();
    },
    true
  );

  // Wire header buttons to navigate cleanly back to home or AI Assistant
  const navHome = document.getElementById('nimi-nav-home');
  navHome?.setAttribute('href', homePathUrl());
  document
    .getElementById('nimi-nav-tools-btn')
    ?.addEventListener('click', () => {
      window.location.href = homePathUrl();
    });
  document.getElementById('nimi-nav-ai-btn')?.addEventListener('click', () => {
    window.location.href = `${homePathUrl()}?tool=ai-assistant`;
  });
  setActiveHeaderButton('tool');

  // Import shared BentoPDF page bootstrap & tool-specific logic AFTER DOM is mounted.
  await Promise.all([
    import('../js/utils/lucide-init.ts'),
    import('../js/utils/full-width.ts'),
    import('../js/utils/simple-mode-footer.ts'),
    import('../js/main.ts'),
  ]);
  await view.loadLogic();
  createIcons({ icons });
  return true;
}

async function bootHomeAndAiWorkspace(startOnAi: boolean): Promise<void> {
  const navHome = document.getElementById('nimi-nav-home');
  navHome?.setAttribute('href', homePathUrl());
  navHome?.addEventListener('click', (event) => {
    event.preventDefault();
    showHomeView(true);
  });
  document
    .getElementById('nimi-nav-tools-btn')
    ?.addEventListener('click', () => {
      showHomeView(true);
    });
  document.getElementById('nimi-nav-ai-btn')?.addEventListener('click', () => {
    showAiAssistantView(true);
  });
  document
    .getElementById('nimi-open-ai-assistant-btn')
    ?.addEventListener('click', () => {
      showAiAssistantView(true);
    });
  window.addEventListener('nimi:open-ai-assistant', () => {
    showAiAssistantView(true);
  });

  await Promise.all([
    import('../js/utils/lucide-init.ts'),
    import('../js/utils/simple-mode-footer.ts'),
    import('../js/main.ts'),
  ]);

  if (startOnAi) {
    showAiAssistantView(false);
  } else {
    setActiveHeaderButton('home');
  }
  createIcons({ icons });
}

export async function bootstrapBentoPdfNimiApp(): Promise<void> {
  // Always observe <nimi-shell> passively: NEVER auto-prompts or opens Nimi Center on startup.
  observeNimiShellPassive({
    onScopeChange: ({ scope, viewKey, retained, reason }) => {
      void notesStore.setScope(scope, viewKey, { retained, reason });
    },
    onRevoked: () => {
      notesStore.purgeAuthenticatedCache();
    },
    onDisconnected: ({ manual, retained }) => {
      if (!retained || manual) {
        notesStore.purgeAuthenticatedCache();
      }
    },
  });

  localizeStaticChrome();

  const requestedTool = getRequestedToolId();
  if (requestedTool && requestedTool !== 'ai-assistant') {
    const loaded = await bootUpstreamTool(requestedTool);
    if (loaded) return;
  }

  await bootHomeAndAiWorkspace(requestedTool === 'ai-assistant');
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  void bootstrapBentoPdfNimiApp();
}
