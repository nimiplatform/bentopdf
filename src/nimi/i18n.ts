import { getNimiShell } from '@nimiplatform/app-shell';

export type NimiUiLocale = 'en' | 'zh';

const MESSAGES = {
  en: {
    navAllTools: 'All Tools',
    navAiAssistant: 'AI PDF Assistant',
    spotlightKicker: 'Nimi AI PDF Assistant',
    spotlightTitle: 'Read, summarize, translate, OCR, and query local PDFs',
    spotlightDesc:
      'All PDF tools run locally in your browser with zero cloud uploads. Open a PDF in the AI Assistant for streaming summaries, structured table extraction, bilingual translation, scanned-page OCR, and grounded Q&A powered on demand by your Nimi PC.',
    spotlightCta: 'Open AI PDF Assistant',
    backToAllTools: 'Back to All Tools',
    assistantTitle: 'Nimi AI PDF Assistant',
    assistantSubtitle:
      'Extract text locally in your browser, optionally run Nimi OCR on scanned pages, and stream AI summaries, structured extraction, translation, or grounded Q&A.',
    modelMainLabel: 'Text model',
    modelOcrLabel: 'OCR model (optional)',
    dropPdfTitle: 'Drop a PDF file here, or click to select',
    dropPdfHint:
      'Text extraction runs locally in your browser. Only text or pages you submit are sent to your connected Nimi Runtime.',
    choosePdf: 'Choose PDF',
    changePdf: 'Open Another PDF',
    clearPdf: 'Clear',
    extractingPdf: 'Extracting local PDF text…',
    noFileLoaded: 'Open a local PDF to get started.',
    pagesLabel: 'pages',
    charsLabel: 'chars extracted',
    scannedPagesDetected: 'scanned / image-only page(s) detected',
    pageRangeLabel: 'Page range (optional)',
    pageRangePlaceholder: 'All pages (e.g. 1-5, 8)',
    ocrLanguagesLabel: 'OCR languages',
    runNimiOcr: 'Run Nimi OCR on Scanned Pages',
    runNimiOcrAll: 'Run Nimi OCR on Selected Pages',
    ocrRunning: 'Running Nimi OCR…',
    ocrCancelled: 'OCR cancelled.',
    ocrCompleted: 'Nimi OCR completed and merged into extracted text.',
    previewExtractedText: 'Preview extracted text',
    modeSummarize: 'Summarize',
    modeExtract: 'Extract Data & Tables',
    modeTranslate: 'Translate',
    modeQa: 'Grounded Q&A',
    translateTargetLabel: 'Target language',
    qaPlaceholder:
      'Ask a question grounded in this PDF (answers cite page numbers)…',
    customInstructionLabel: 'Additional instructions (optional)',
    customInstructionPlaceholder:
      'e.g., Focus on financial risks, keep bullet points concise…',
    runAi: 'Run AI Analysis',
    askQuestion: 'Ask PDF',
    stopGeneration: 'Stop',
    streamingLabel: 'Streaming from Nimi Runtime…',
    cancelledLabel: 'Generation cancelled.',
    completedLabel: 'Completed',
    outputTitle: 'AI Output',
    outputEmpty:
      'Run Summarize, Extract Data & Tables, Translate, or ask a question to view streaming results here.',
    copyOutput: 'Copy',
    copiedOutput: 'Copied!',
    exportMd: 'Export .md',
    exportTxt: 'Export .txt',
    saveNote: 'Save Note',
    savedToNimiPc: 'Saved to Nimi PC',
    savedToGuest: 'Saved as Guest Draft (local only)',
    notesHeading: 'Saved Analysis Notes',
    notesSyncedBadge: 'Nimi PC Storage',
    notesGuestBadge: 'Guest Drafts (Not synced)',
    connectToSync: 'Connect Nimi PC to Sync',
    notesEmpty: 'No saved PDF analysis notes yet.',
    openNote: 'Open',
    deleteNote: 'Delete',
    guestImportTitle: 'Import local guest notes to your Nimi PC?',
    guestImportDesc:
      'You have local guest analysis note(s) created before connecting. Guest drafts are kept isolated unless you explicitly import them.',
    importGuestNotes: 'Import to Nimi PC',
    discardGuestNotes: 'Discard Guest Drafts',
    qaHistoryTitle: 'Conversation',
    clearQaHistory: 'Clear Q&A',
    connectionRequiredNotice:
      'Connect your Nimi PC and configure the required model in Nimi Center to continue.',
    emptyDocumentError:
      'No selectable text was found in the selected pages. Run Nimi OCR first if this is a scanned PDF.',
    truncatedContextNote:
      'Long PDF truncated to fit context budget; use Page Range to focus on specific sections.',
    ocrPageCta:
      'Need AI-powered OCR? Open this PDF in Nimi AI PDF Assistant to run your Nimi PC OCR model and immediately summarize or query the text.',
    openInAiAssistant: 'Open AI PDF Assistant',
  },
  zh: {
    navAllTools: '全部工具',
    navAiAssistant: 'AI PDF 助手',
    spotlightKicker: 'Nimi AI PDF 助手',
    spotlightTitle: '本地阅读、摘要、翻译、OCR 识别与 PDF 问答',
    spotlightDesc:
      '所有 PDF 工具均在浏览器本地运行，不上传至第三方服务器。打开 AI PDF 助手即可体验按需调用 Nimi PC 的流式摘要、结构化表格提取、双语翻译、扫描页 OCR 与带页码引用的问答。',
    spotlightCta: '打开 AI PDF 助手',
    backToAllTools: '返回全部工具',
    assistantTitle: 'Nimi AI PDF 助手',
    assistantSubtitle:
      '先在浏览器本地提取 PDF 文本，扫描页可按需调用 Nimi OCR，再流式执行摘要总结、结构化提取、双语翻译或带页码引用的文档问答。',
    modelMainLabel: '文本模型',
    modelOcrLabel: 'OCR 模型（可选）',
    dropPdfTitle: '拖拽 PDF 文件到此处，或点击选择',
    dropPdfHint:
      '文本提取完全在浏览器本地完成；仅在你主动发起分析或 OCR 时通过已连接的 Nimi Runtime 处理所选内容。',
    choosePdf: '选择 PDF',
    changePdf: '切换 PDF',
    clearPdf: '清空',
    extractingPdf: '正在本地提取 PDF 文本…',
    noFileLoaded: '请先打开一个本地 PDF 文件。',
    pagesLabel: '页',
    charsLabel: '字符已提取',
    scannedPagesDetected: '页疑似扫描件（缺少内嵌文字）',
    pageRangeLabel: '页码范围（可选）',
    pageRangePlaceholder: '全部页面（例如 1-5, 8）',
    ocrLanguagesLabel: 'OCR 语言',
    runNimiOcr: '对扫描页运行 Nimi OCR',
    runNimiOcrAll: '对所选页运行 Nimi OCR',
    ocrRunning: '正在执行 Nimi OCR…',
    ocrCancelled: 'OCR 已取消。',
    ocrCompleted: 'Nimi OCR 识别完成，文字已合并到当前文档。',
    previewExtractedText: '预览已提取文本',
    modeSummarize: '摘要总结',
    modeExtract: '提取数据与表格',
    modeTranslate: '双语翻译',
    modeQa: '文档问答',
    translateTargetLabel: '目标语言',
    qaPlaceholder: '针对这份 PDF 提问（回答会标注来源页码）…',
    customInstructionLabel: '补充要求（可选）',
    customInstructionPlaceholder: '例如：重点提炼合同风险条款、保持条目精炼…',
    runAi: '开始 AI 分析',
    askQuestion: '提问',
    stopGeneration: '停止生成',
    streamingLabel: '正在从 Nimi Runtime 流式生成…',
    cancelledLabel: '生成已取消。',
    completedLabel: '已完成',
    outputTitle: 'AI 输出结果',
    outputEmpty:
      '选择摘要总结、提取数据与表格、双语翻译或输入问题后，流式结果将显示在此处。',
    copyOutput: '复制',
    copiedOutput: '已复制',
    exportMd: '导出 .md',
    exportTxt: '导出 .txt',
    saveNote: '保存笔记',
    savedToNimiPc: '已保存到 Nimi PC',
    savedToGuest: '已存为本地访客草稿（未同步）',
    notesHeading: '已保存分析笔记',
    notesSyncedBadge: 'Nimi PC 存储',
    notesGuestBadge: '访客草稿（未同步）',
    connectToSync: '连接 Nimi PC 同步',
    notesEmpty: '暂无已保存的 PDF 分析笔记。',
    openNote: '查看',
    deleteNote: '删除',
    guestImportTitle: '是否将本地访客笔记导入到你的 Nimi PC？',
    guestImportDesc:
      '检测到你在连接 Nimi 之前创建了本地访客笔记。访客草稿与账号存储严格隔离，仅在你确认后才会导入。',
    importGuestNotes: '导入到 Nimi PC',
    discardGuestNotes: '丢弃访客草稿',
    qaHistoryTitle: '对话记录',
    clearQaHistory: '清空问答',
    connectionRequiredNotice:
      '请在 Nimi Center 中连接你的 Nimi PC 并配置对应模型后再继续。',
    emptyDocumentError:
      '所选页面未提取到可选中文本。如果这是扫描版 PDF，请先点击运行 Nimi OCR。',
    truncatedContextNote:
      '文档较长已按上下文预算截断；可通过“页码范围”聚焦特定章节。',
    ocrPageCta:
      '需要 AI 增强 OCR？在 Nimi AI PDF 助手中打开此 PDF，即可调用你的 Nimi PC OCR 模型并直接总结或问答。',
    openInAiAssistant: '打开 AI PDF 助手',
  },
} as const;

export type NimiMessageKey = keyof typeof MESSAGES.en;

export function detectNimiUiLocale(): NimiUiLocale {
  try {
    const stored = window.localStorage.getItem('bentopdf-language');
    if (stored) {
      return stored.toLowerCase().startsWith('zh') ? 'zh' : 'en';
    }
  } catch {
    // Ignore storage access failures in restricted environments.
  }
  const docLang =
    typeof document !== 'undefined'
      ? document.documentElement?.lang?.toLowerCase() || ''
      : '';
  if (docLang.startsWith('zh')) return 'zh';
  if (docLang.startsWith('en')) return 'en';

  const shellLocale = getNimiShell()?.locale;
  if (shellLocale === 'zh') return 'zh';
  if (shellLocale === 'en') return 'en';

  const navLang =
    typeof navigator !== 'undefined'
      ? (navigator.language || '').toLowerCase()
      : '';
  return navLang.startsWith('zh') ? 'zh' : 'en';
}

export function nt(key: NimiMessageKey, locale = detectNimiUiLocale()): string {
  return MESSAGES[locale][key];
}
