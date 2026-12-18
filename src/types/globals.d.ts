/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_TESSERACT_WORKER_URL?: string;
  readonly VITE_TESSERACT_CORE_URL?: string;
  readonly VITE_TESSERACT_LANG_URL?: string;
  readonly VITE_TESSERACT_AVAILABLE_LANGUAGES?: string;
  readonly VITE_OCR_FONT_BASE_URL?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare const __SIMPLE_MODE__: boolean;
declare const __NIMI_MODE__: boolean;
declare const __DISABLE_GITHUB_STARS__: boolean;
declare const __DISABLED_TOOLS__: string[];
declare const __ENGINE_VERSION__: string;

declare module 'virtual:bentopdf-tool-views' {
  export interface BentoToolViewDescriptor {
    readonly id: string;
    readonly title: string;
    readonly bodyClass: string;
    readonly styles: string;
    readonly html: string;
    readonly loadLogic: () => Promise<void>;
  }

  export const TOOL_VIEW_IDS: readonly string[];
  export function loadToolView(
    toolId: string
  ): Promise<BentoToolViewDescriptor | null>;
}
