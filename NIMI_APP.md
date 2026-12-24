# BentoPDF

BentoPDF is a privacy-first, client-side PDF toolkit for Nimi Desktop and Hosted Web. Merge, split, compress, edit, convert, organize, protect, and OCR PDFs directly inside your device—with zero third-party file uploads and an integrated **Nimi AI PDF Assistant** for summarizing, extracting structured tables/data, translating, and running grounded Q&A over locally opened documents.

## First steps

1. Open BentoPDF and pick any PDF tool immediately from the tool grid—no sign-in is required for local PDF operations (merge, split, compress, edit, rotate, protect, convert, and more).
2. Click **AI PDF Assistant** at the top of the workspace and drop or select a local PDF. Embedded text is extracted locally in your browser right away.
3. Choose **Summarize**, **Extract Data**, **Translate**, or ask a question in **Q&A**. If a PDF contains scanned image pages without selectable text, click **Run Nimi OCR** first. When you run an AI action or save notes to your Nimi PC, Nimi Center slides out on demand so you can sign in and connect your Nimi PC.

## Models and configuration

All AI routing and credentials are managed by Nimi Center on your Nimi PC. BentoPDF never requests or stores third-party model API keys.

- **AI PDF Assistant (`main`, required for AI):** Primary text generation model used for streaming summaries, structured extraction, bilingual translation, and page-cited Q&A.
- **Scanned PDF OCR (`ocr`, optional):** Optional Nimi `document.ocr` model for recognizing text from rendered scanned PDF pages when embedded text is missing or sparse.

## Data handling and storage

- **Local PDF processing:** Standard PDF tools run locally inside the browser using WebAssembly and JavaScript; your PDF files are never uploaded to external web servers.
- **AI text and OCR requests:** When you explicitly invoke an AI action or Nimi OCR, only the extracted text or rendered page images you choose to process are sent through your connected Nimi Runtime to your selected local or cloud model.
- **Local browser drafts (offline / before connecting Nimi):** Saved AI PDF analysis notes are kept locally in browser storage (`bentopdf:guest:ai-notes`) and are never silently merged into your Nimi PC account. You can export analysis output as Markdown (`.md`) or plain text (`.txt`) at any time.
- **Connected Nimi PC storage:** Saved AI analysis notes persist in your account-isolated Nimi Runtime managed storage (`bentopdf/ai-notes-v1.json`). Use **Open from Nimi PC** or **Save Note** inside the Saved Analysis Notes workspace whenever you want to load or save notes on your Nimi PC.
- **Disconnects, sign-out, and revocation:** Transient disconnects abort in-flight AI streams and OCR jobs while preserving your active PDF session, output, and notes. Explicit sign-out, revocation, or account switch aborts in-flight jobs and clears authenticated in-memory note caches.

## Known limitations

- **Bundle size and sandbox compatibility:** To stay self-contained within Nimi Desktop `managed-web` limits and strict Content Security Policy rules, LibreOffice WASM Office-to-PDF converters, `wasm-vips` TIFF conversion, and iframe-based legacy PDF viewers (`Add Stamps`, `Form Filler`, `Sign PDF`) are excluded from the Nimi build. Native DOM tools including **PDF Editor**, **Edit PDF Text**, **Create PDF Form**, **Digital Signature**, and 100+ core PDF utilities remain available locally.
- **Optional external WASM toolkits:** Tools that rely on optional PyMuPDF or Ghostscript WASM modules require network access to their configured provider URL unless self-hosted. Core tools powered by PDF-lib, PDF.js, CoherentPDF, QPDF, PDFium, and Hyper Compress run completely offline out of the box.
- **Separate Desktop and Web partitions:** Desktop (`managed-web`) and Hosted Web (`web`) maintain independent Runtime storage partitions. Export notes as Markdown or text to move copies between environments.

## Help and source

- Adapted repository: https://github.com/nimiplatform/bentopdf
- Upstream project (AGPL-3.0): https://github.com/alam00000/bentopdf
- Issues and support: [Nimi Issues](https://github.com/nimiplatform/nimi/issues)
