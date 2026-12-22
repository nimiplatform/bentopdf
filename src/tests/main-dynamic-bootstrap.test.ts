import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function setReadyState(state: 'loading' | 'interactive' | 'complete'): void {
  Object.defineProperty(document, 'readyState', {
    configurable: true,
    value: state,
  });
}

function mountHomeGridDom(): void {
  document.body.innerHTML = `
    <div id="grid-view">
      <div id="tools-header">
        <h2>All Tools</h2>
        <p>Subtitle</p>
      </div>
      <input id="search-bar" type="text" />
      <div id="tool-grid"></div>
    </div>
    <div id="tool-interface" class="hidden">
      <div id="tool-content"></div>
      <button id="back-to-grid" type="button">Back</button>
    </div>
    <div id="loader-modal" class="hidden"><p id="loader-text"></p></div>
    <div id="alert-modal" class="hidden">
      <h3 id="alert-title"></h3>
      <p id="alert-message"></p>
      <button id="alert-ok" type="button">OK</button>
    </div>
  `;
}

describe('dynamic import bootstrap after load/DOMContentLoaded', () => {
  const originalReadyState = Object.getOwnPropertyDescriptor(
    document,
    'readyState'
  );

  beforeEach(() => {
    vi.resetModules();
    window.localStorage.clear();
    vi.stubGlobal('__SIMPLE_MODE__', true);
    vi.stubGlobal('__NIMI_MODE__', true);
    vi.stubGlobal('__DISABLE_GITHUB_STARS__', true);
    vi.stubGlobal('__BRAND_NAME__', 'BentoPDF');
    vi.stubGlobal('__DISABLED_TOOLS__', []);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('', { status: 404 }))
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (originalReadyState) {
      Object.defineProperty(document, 'readyState', originalReadyState);
    } else {
      delete (document as unknown as Record<string, unknown>).readyState;
    }
    vi.restoreAllMocks();
  });

  it('initializes #tool-grid immediately when main.ts is dynamically imported with document.readyState === complete', async () => {
    setReadyState('complete');
    mountHomeGridDom();

    await import('../js/main.js');

    await vi.waitFor(() => {
      const cards = document.querySelectorAll('#tool-grid .tool-card');
      expect(cards.length).toBeGreaterThan(100);
    });

    const initialCount = document.querySelectorAll(
      '#tool-grid .tool-card'
    ).length;
    expect(
      document.querySelector('#tool-grid a.tool-card[href*="rotate-pdf"]')
    ).not.toBeNull();

    // Dispatching a late load event must NOT re-run init or duplicate cards.
    window.dispatchEvent(new Event('load'));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.querySelectorAll('#tool-grid .tool-card')).toHaveLength(
      initialCount
    );
  });

  it('waits for window load once when main.ts is imported while document.readyState === interactive', async () => {
    setReadyState('interactive');
    mountHomeGridDom();

    await import('../js/main.js');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(document.querySelectorAll('#tool-grid .tool-card')).toHaveLength(0);

    window.dispatchEvent(new Event('load'));
    await vi.waitFor(() => {
      expect(
        document.querySelectorAll('#tool-grid .tool-card').length
      ).toBeGreaterThan(100);
    });
  });

  it('renders lucide icons immediately when lucide-init.ts is dynamically imported after DOMContentLoaded', async () => {
    setReadyState('complete');
    document.body.innerHTML = '<i data-lucide="sparkles"></i>';

    await import('../js/utils/lucide-init.js');

    expect(document.querySelector('svg')).not.toBeNull();
  });

  it('resolves live DOM elements in ui.ts after home shell is replaced by a tool page without throwing in main.ts', async () => {
    setReadyState('complete');
    document.body.innerHTML = `
      <div id="home-shell-root">
        <div id="grid-view">
          <input id="search-bar" type="text" />
          <div id="tool-grid"></div>
        </div>
        <div id="loader-modal" data-origin="home" class="hidden"><p id="loader-text"></p></div>
      </div>
      <main id="tool-page-host" class="hidden"></main>
    `;

    // Import ui.ts BEFORE home shell is replaced (mirrors entry chunk evaluation on ?tool=rotate-pdf).
    const { dom, showLoader } = await import('../js/ui.js');
    expect(dom.toolGrid).not.toBeNull();

    // Replace home shell with tool page DOM.
    document.getElementById('home-shell-root')!.innerHTML = '';
    const toolHost = document.getElementById('tool-page-host')!;
    toolHost.classList.remove('hidden');
    toolHost.innerHTML =
      '<div id="loader-modal" data-origin="tool" class="hidden"><p id="loader-text"></p></div>';

    expect(dom.toolGrid).toBeNull();
    expect(dom.loaderModal?.getAttribute('data-origin')).toBe('tool');

    showLoader('Working...');
    expect(dom.loaderModal?.classList.contains('hidden')).toBe(false);

    // Importing main.ts now must cleanly skip home-grid initialization without errors.
    await expect(import('../js/main.js')).resolves.toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 30));
  });
});
