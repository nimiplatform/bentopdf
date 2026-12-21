import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path, { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import handlebars from 'vite-plugin-handlebars';
import { nodePolyfills } from 'vite-plugin-node-polyfills';
import { defineConfig } from 'vitest/config';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = __dirname;

/**
 * Tools excluded from the self-contained Nimi carrier builds:
 * - 13 LibreOffice WASM Office-to-PDF tools (74.3 MiB WASM > 64 MiB managed-web
 *   budget, plus SharedArrayBuffer requirement).
 * - pdf-to-tiff (5.6 MiB wasm-vips + SharedArrayBuffer requirement).
 * - 3 legacy iframe PDF.js viewer tools (add-stamps, form-filler, sign-pdf),
 *   blocked by managed-web's `frame-ancestors 'none'` CSP and bundling 29+ MiB
 *   of duplicate viewer frames; native DOM PDF Editor, Edit PDF Text, Form
 *   Creator, and Digital Signature remain fully available.
 */
export const NIMI_EXCLUDED_TOOLS = [
  'word-to-pdf',
  'excel-to-pdf',
  'powerpoint-to-pdf',
  'odt-to-pdf',
  'ods-to-pdf',
  'odp-to-pdf',
  'odg-to-pdf',
  'rtf-to-pdf',
  'pages-to-pdf',
  'pub-to-pdf',
  'vsd-to-pdf',
  'wpd-to-pdf',
  'wps-to-pdf',
  'pdf-to-tiff',
  'add-stamps',
  'form-filler',
  'sign-pdf',
] as const;

const SEO_ALIAS_PAGES = new Set([
  'compress-pdf-to-100kb',
  'compress-pdf-to-200kb',
  'compress-pdf-to-500kb',
  'compress-pdf-to-1mb',
  'compress-pdf-to-2mb',
  'compress-pdf-for-email',
]);

const EXCLUDED_TOOL_SET = new Set<string>([
  ...NIMI_EXCLUDED_TOOLS,
  ...SEO_ALIAS_PAGES,
]);

const TOOL_EXTRA_CSS: Record<string, string[]> = {
  bookmark: ['/src/css/bookmark.css'],
  'crop-pdf': ['cropperjs/dist/cropper.min.css'],
  'edit-pdf-text': ['/src/css/edit-pdf-text.css'],
  'markdown-to-pdf': ['/src/css/markdown-editor.css'],
};

function engineVersion(): string {
  try {
    const dir = resolve(repoRoot, 'node_modules/bentopdf-pdfium');
    const h = createHash('sha256');
    for (const f of ['editcore.js', 'editcore.wasm']) {
      h.update(fs.readFileSync(resolve(dir, f)));
    }
    return h.digest('hex').slice(0, 12);
  } catch {
    return 'dev';
  }
}

function readCompressOptionsPartial(): string {
  const partialPath = resolve(repoRoot, 'src/partials/compress-options.html');
  if (!fs.existsSync(partialPath)) return '';
  return fs
    .readFileSync(partialPath, 'utf8')
    .replaceAll('{{targetSize}}', '')
    .replaceAll('{{targetUnit}}', 'mb');
}

interface ExtractedToolPage {
  id: string;
  title: string;
  bodyClass: string;
  styles: string;
  html: string;
  logicScripts: string[];
  extraCss: string[];
}

function extractToolPage(toolId: string, filePath: string): ExtractedToolPage {
  const raw = fs.readFileSync(filePath, 'utf8');
  const titleMatch = raw.match(/<title>([\s\S]*?)<\/title>/i);
  const title = (titleMatch?.[1] ?? toolId).replace(/\s+/g, ' ').trim();

  const styleMatches = [...raw.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)];
  const styles = styleMatches
    .map((m) => m[1].trim())
    .filter(Boolean)
    .join('\n');

  const bodyMatch = raw.match(/<body([^>]*)>([\s\S]*?)<\/body>/i);
  const bodyAttrs = bodyMatch?.[1] ?? '';
  const classMatch = bodyAttrs.match(/\bclass=["']([^"']+)["']/i);
  const bodyClass = classMatch?.[1] ?? 'antialiased bg-gray-900';

  let bodyHtml = bodyMatch?.[2] ?? '';

  // Collect module scripts specific to this tool (exclude global/chrome scripts)
  const scriptMatches = [
    ...bodyHtml.matchAll(
      /<script\b[^>]*type=["']module["'][^>]*src=["']([^"']+)["'][^>]*>\s*<\/script>/gi
    ),
  ];
  const logicScripts = scriptMatches
    .map((m) => m[1])
    .filter(
      (src) =>
        !/\/(?:lucide-init|full-width|simple-mode-footer|mobileMenu|main|sw-register)\.[jt]s$/i.test(
          src
        )
    );

  // Expand Handlebars compress-options partial if present
  if (bodyHtml.includes('compress-options')) {
    bodyHtml = bodyHtml.replace(
      /\{\{>\s*compress-options[^}]*\}\}/g,
      readCompressOptionsPartial()
    );
  }

  // Strip navbar, footer, JSON-LD, all <script> blocks, and SEO marketing sections
  bodyHtml = bodyHtml
    .replace(/\{\{>\s*(?:navbar|footer)[^}]*\}\}/g, '')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
    .replace(/<!--\s*(?:How It Works|Related Tools|FAQ)[\s\S]*?-->/gi, '')
    .replace(
      /<section\b[^>]*>[\s\S]*?(?:data-i18n=["'](?:howItWorks\.title|relatedTools\.title|faq\.sectionTitle)["']|How It Works|Related PDF Tools|Frequently Asked Questions)[\s\S]*?<\/section>/gi,
      ''
    )
    .trim();

  return {
    id: toolId,
    title,
    bodyClass,
    styles,
    html: bodyHtml,
    logicScripts,
    extraCss: TOOL_EXTRA_CSS[toolId] ?? [],
  };
}

/**
 * Virtual module plugin `virtual:bentopdf-tool-views` that compiles all enabled
 * `src/pages/*.html` tools into code-split dynamic chunks so the entire app runs
 * cleanly from a single `index.html` (`routing_mode: spa` + `managed-web` safe).
 */
function bentopdfToolViewsPlugin(): Plugin {
  const virtualId = 'virtual:bentopdf-tool-views';
  const resolvedVirtualId = `\0${virtualId}`;
  const chunkPrefix = '\0virtual:bentopdf-tool-view:';

  const pagesDir = resolve(repoRoot, 'src/pages');

  function listEnabledToolIds(): string[] {
    if (!fs.existsSync(pagesDir)) return [];
    return fs
      .readdirSync(pagesDir)
      .filter((f) => f.endsWith('.html'))
      .map((f) => f.replace(/\.html$/i, ''))
      .filter((id) => !EXCLUDED_TOOL_SET.has(id))
      .sort();
  }

  return {
    name: 'bentopdf-tool-views',
    resolveId(id) {
      if (id === virtualId) return resolvedVirtualId;
      if (id.startsWith(chunkPrefix)) return id;
      return null;
    },
    load(id) {
      if (id === resolvedVirtualId) {
        const toolIds = listEnabledToolIds();
        const cases = toolIds
          .map(
            (toolId) =>
              `  ${JSON.stringify(toolId)}: () => import(${JSON.stringify(
                `${chunkPrefix}${toolId}`
              )}),`
          )
          .join('\n');
        return [
          `export const TOOL_VIEW_IDS = ${JSON.stringify(toolIds)};`,
          `const loaders = {\n${cases}\n};`,
          `export async function loadToolView(toolId) {`,
          `  const loader = loaders[toolId];`,
          `  if (!loader) return null;`,
          `  const mod = await loader();`,
          `  return mod.default;`,
          `}`,
        ].join('\n');
      }
      if (id.startsWith(chunkPrefix)) {
        const toolId = id.slice(chunkPrefix.length);
        const filePath = resolve(pagesDir, `${toolId}.html`);
        if (!fs.existsSync(filePath)) return 'export default null;';
        const extracted = extractToolPage(toolId, filePath);
        const cssImports = extracted.extraCss
          .map((css) => `await import(${JSON.stringify(css)});`)
          .join('\n      ');
        const jsImports = extracted.logicScripts
          .map((src) => `await import(${JSON.stringify(src)});`)
          .join('\n      ');
        return [
          `export default {`,
          `  id: ${JSON.stringify(extracted.id)},`,
          `  title: ${JSON.stringify(extracted.title)},`,
          `  bodyClass: ${JSON.stringify(extracted.bodyClass)},`,
          `  styles: ${JSON.stringify(extracted.styles)},`,
          `  html: ${JSON.stringify(extracted.html)},`,
          `  async loadLogic() {`,
          `    ${cssImports}`,
          `    ${jsImports}`,
          `  },`,
          `};`,
        ].join('\n');
      }
      return null;
    },
  };
}

/**
 * Strips legacy .svg/.ttf/.woff fallback sources from @phosphor-icons/web CSS so
 * Chromium/Electron bundles only the compact Phosphor.woff2 (140 KiB vs 3.9 MiB).
 */
function phosphorWoff2OnlyPlugin(): Plugin {
  return {
    name: 'phosphor-woff2-only',
    enforce: 'pre',
    transform(code, id) {
      const normalized = id.replace(/\\/g, '/');
      if (
        normalized.includes('@phosphor-icons/web/') &&
        /\.css(?:\?|$)/.test(normalized)
      ) {
        return code.replace(
          /src:[\s\S]*?url\("\.\/Phosphor\.woff2"\)\s*format\("woff2"\)[\s\S]*?;/,
          'src: url("./Phosphor.woff2") format("woff2");'
        );
      }
      return null;
    },
  };
}

/**
 * Prunes oversized or unused public/ artifacts from built dist outputs so
 * desktop-universal fits comfortably within Nimi's 64 MiB / 10,000-entry budget.
 */
function pruneBuildOutputPlugin(): Plugin {
  const removableTopPaths = [
    'libreoffice-wasm',
    'pdfjs-annotation-viewer',
    'sw.js',
    'service-worker.js',
    '404.html',
    'funding.json',
    'robots.txt',
    'CHANGELOG.md',
    '.well-known',
    'site.webmanifest',
  ];

  const removableImages = [
    'og-pdf-converter.png',
    'og-pdf-editor.png',
    'og-pdf-merge-split.png',
    'og-pdf-security.png',
    'og-tools.png',
    'bentopdf-tools.png',
    'author-alam.jpg',
    'nvidia-inception.svg',
    'vultr-logo-dark.svg',
    'vultr-logo-light.svg',
    'gdpr.svg',
    'ccpa.svg',
    'hipaa.svg',
  ];

  const pdfjsViewerKeepDirs = new Set([
    'wasm',
    'cmaps',
    'standard_fonts',
    'iccs',
  ]);

  return {
    name: 'prune-nimi-build-output',
    apply: 'build',
    enforce: 'post',
    writeBundle(options) {
      const outDir = options.dir;
      if (!outDir || !fs.existsSync(outDir)) return;

      for (const rel of removableTopPaths) {
        fs.rmSync(resolve(outDir, rel), { recursive: true, force: true });
      }

      const imagesDir = resolve(outDir, 'images');
      if (fs.existsSync(imagesDir)) {
        for (const img of removableImages) {
          fs.rmSync(resolve(imagesDir, img), { force: true });
        }
      }

      const pdfjsViewerDir = resolve(outDir, 'pdfjs-viewer');
      if (fs.existsSync(pdfjsViewerDir)) {
        for (const entry of fs.readdirSync(pdfjsViewerDir)) {
          if (!pdfjsViewerKeepDirs.has(entry)) {
            fs.rmSync(resolve(pdfjsViewerDir, entry), {
              recursive: true,
              force: true,
            });
          }
        }
      }
    },
  };
}

export default defineConfig(({ mode }) => {
  const isWebRelease = mode === 'web-release';
  const isWebCarrier =
    mode === 'web' || isWebRelease || process.env.NIMI_APP_CARRIER === 'web';
  const outDir = resolve(repoRoot, isWebCarrier ? 'dist-web' : 'dist/renderer');
  const pkg = JSON.parse(
    fs.readFileSync(resolve(repoRoot, 'package.json'), 'utf8')
  ) as { version?: string };
  const releaseVersion =
    process.env.NIMI_WEB_VERSION?.trim() || pkg.version?.trim() || '0.0.0';
  const assetPrefix = isWebRelease
    ? `_releases/${releaseVersion}/assets`
    : 'assets';
  const pluginEnv: Record<string, string> = {};
  if (isWebCarrier) {
    pluginEnv.NIMI_APP_CARRIER = 'web';
  }

  return {
    base: isWebCarrier ? '/' : './',
    worker: {
      format: 'es' as const,
      ...(isWebRelease
        ? {
            rollupOptions: {
              output: {
                entryFileNames: `${assetPrefix}/[name]-[hash].js`,
                chunkFileNames: `${assetPrefix}/[name]-[hash].js`,
                assetFileNames: `${assetPrefix}/[name]-[hash][extname]`,
              },
            },
          }
        : {}),
    },
    plugins: [
      nimiAppVitePlugin({
        root: repoRoot,
        ...(isWebRelease ? { release: true } : {}),
        ...(Object.keys(pluginEnv).length > 0 ? { env: pluginEnv } : {}),
      }),
      phosphorWoff2OnlyPlugin(),
      bentopdfToolViewsPlugin(),
      handlebars({
        partialDirectory: resolve(repoRoot, 'src/partials'),
        context: {
          baseUrl: isWebCarrier ? '/' : './',
          docsUrl: 'https://github.com/nimiplatform/bentopdf',
          simpleMode: true,
          brandName: 'BentoPDF',
          brandLogo: '',
          footerText: '',
          appVersion: pkg.version || '2.8.12',
          showAds: false,
        },
      }),
      tailwindcss(),
      nodePolyfills({
        include: ['buffer', 'stream', 'util', 'zlib', 'process'],
        globals: {
          Buffer: true,
          global: false,
          process: true,
        },
      }),
      pruneBuildOutputPlugin(),
    ],
    define: {
      __SIMPLE_MODE__: JSON.stringify(true),
      __NIMI_MODE__: JSON.stringify(true),
      __DISABLE_GITHUB_STARS__: JSON.stringify(true),
      __BRAND_NAME__: JSON.stringify('BentoPDF'),
      __DISABLED_TOOLS__: JSON.stringify([...NIMI_EXCLUDED_TOOLS]),
      __ENGINE_VERSION__: JSON.stringify(engineVersion()),
    },
    resolve: {
      alias: {
        '@/types': resolve(repoRoot, 'src/js/types/index.ts'),
        '@': resolve(repoRoot, 'src'),
        stream: 'stream-browserify',
        zlib: 'browserify-zlib',
      },
    },
    optimizeDeps: {
      include: ['pdfkit', 'blob-stream'],
      exclude: [
        'coherentpdf',
        'wasm-vips',
        'bentopdf-pdfium',
        'hyper-compress-wasm',
      ],
    },
    server: {
      host: '127.0.0.1',
      port: 4403,
      strictPort: true,
      watch: {
        ignored: ['!**/node_modules/bentopdf-pdfium/**'],
      },
    },
    build: {
      outDir,
      emptyOutDir: true,
      rollupOptions: {
        input: {
          main: resolve(repoRoot, 'index.html'),
        },
        output: {
          ...(isWebRelease
            ? {
                entryFileNames: `${assetPrefix}/[name]-[hash].js`,
                chunkFileNames: `${assetPrefix}/[name]-[hash].js`,
              }
            : {}),
          assetFileNames: (assetInfo) => {
            const name = assetInfo.names?.[0] ?? '';
            if (name.endsWith('.mjs')) {
              return `${assetPrefix}/[name]-[hash].js`;
            }
            return `${assetPrefix}/[name]-[hash][extname]`;
          },
        },
      },
    },
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: './src/tests/setup.ts',
    },
  };
});
