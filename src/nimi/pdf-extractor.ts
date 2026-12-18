import { getPDFDocument } from '../js/utils/helpers.js';
import { loadPdfWithPasswordPrompt } from '../js/utils/password-prompt.js';
import type { PdfPageText } from './runtime-bridge.js';

export interface ExtractedLocalPdf {
  readonly fileName: string;
  readonly fileSize: number;
  readonly pdfBytes: Uint8Array;
  readonly pageCount: number;
  readonly totalChars: number;
  readonly scannedPages: readonly number[];
  readonly pages: PdfPageText[];
}

const SCANNED_PAGE_CHAR_THRESHOLD = 25;

/** Parses a human page range like "1-3, 5, 8-10" into sorted unique 1-based page numbers. */
export function parsePageRange(raw: string, totalPages: number): number[] {
  const trimmed = raw.trim();
  if (!trimmed) {
    return Array.from({ length: totalPages }, (_, index) => index + 1);
  }
  const selected = new Set<number>();
  for (const segment of trimmed.split(',')) {
    const part = segment.trim();
    if (!part) continue;
    const rangeMatch = /^(\d+)\s*-\s*(\d+)$/.exec(part);
    if (rangeMatch) {
      const start = Math.max(1, Math.min(totalPages, Number(rangeMatch[1])));
      const end = Math.max(1, Math.min(totalPages, Number(rangeMatch[2])));
      const low = Math.min(start, end);
      const high = Math.max(start, end);
      for (let page = low; page <= high; page += 1) {
        selected.add(page);
      }
      continue;
    }
    const single = Number(part);
    if (Number.isInteger(single) && single >= 1 && single <= totalPages) {
      selected.add(single);
    }
  }
  return [...selected].sort((a, b) => a - b);
}

/**
 * Extracts text per page locally in the browser using PDF.js.
 * Zero files leave the device during extraction.
 */
export async function extractLocalPdfText(
  file: File,
  onProgress?: (current: number, total: number) => void
): Promise<ExtractedLocalPdf | null> {
  const loaded = await loadPdfWithPasswordPrompt(file);
  if (!loaded) return null;

  const { pdf, file: decryptedFile } = loaded;
  const pdfBytes = new Uint8Array(await decryptedFile.arrayBuffer());
  const pages: PdfPageText[] = [];
  const scannedPages: number[] = [];
  let totalChars = 0;

  try {
    for (let pageNum = 1; pageNum <= pdf.numPages; pageNum += 1) {
      const page = await pdf.getPage(pageNum);
      const textContent = await page.getTextContent();
      const parts: string[] = [];
      for (const item of textContent.items) {
        if ('str' in item && typeof item.str === 'string') {
          parts.push(item.str);
          if ('hasEOL' in item && item.hasEOL) {
            parts.push('\n');
          } else {
            parts.push(' ');
          }
        }
      }
      const normalized = parts
        .join('')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/[ \t]{2,}/g, ' ')
        .trim();
      const charCount = normalized.length;
      const likelyScanned = charCount < SCANNED_PAGE_CHAR_THRESHOLD;
      if (likelyScanned) {
        scannedPages.push(pageNum);
      }
      totalChars += charCount;
      pages.push({
        pageNumber: pageNum,
        text: normalized,
        charCount,
        likelyScanned,
      });
      onProgress?.(pageNum, pdf.numPages);
    }

    return {
      fileName: decryptedFile.name,
      fileSize: decryptedFile.size,
      pdfBytes,
      pageCount: pdf.numPages,
      totalChars,
      scannedPages,
      pages,
    };
  } finally {
    await pdf.destroy();
  }
}

/** Renders a single PDF page to PNG bytes locally using an offscreen `<canvas>` for Nimi OCR. */
export async function renderPdfPageToPng(
  pdfBytes: Uint8Array,
  pageNumber: number,
  scale = 2.0
): Promise<Uint8Array> {
  const pdf = await getPDFDocument({ data: pdfBytes.slice() }).promise;
  try {
    const page = await pdf.getPage(pageNumber);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Canvas 2D context unavailable for OCR page rendering.');
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas, canvasContext: ctx, viewport }).promise;

    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (result) resolve(result);
          else reject(new Error('Failed to encode PDF page as PNG.'));
        },
        'image/png',
        0.92
      );
    });
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    await pdf.destroy();
  }
}
