# BentoPDF

BentoPDF 是一款面向 Nimi 桌面端与 Hosted Web 的隐私优先本地 PDF 工具箱。你可以在设备本地完成 PDF 合并、拆分、压缩、编辑、格式转换、页面整理、加密保护与 OCR 识别，无需将文件上传到外部网站；并内置按需调用的 **Nimi AI PDF 助手**，支持对本地打开的 PDF 进行流式摘要、结构化数据与表格提取、双语翻译和带页码引用的问答。

## 快速上手

1. 打开 BentoPDF 后即可直接使用工具网格中的全部本地 PDF 工具，无需预先登录 Nimi。
2. 点击顶部醒目的 **AI PDF Assistant（AI PDF 助手）**，拖入或选择一个本地 PDF 文件，系统会立即在浏览器本地提取文档文本。
3. 选择**摘要总结**、**信息与表格提取**、**双语翻译**，或在**文档问答**中提问。若文档为扫描件缺少可选中文本，可先点击**运行 Nimi OCR** 识别页面文字。首次触发 AI 分析或将笔记保存到 Nimi PC 时，Nimi Center 会按需滑出引导登录并连接你的 Nimi PC。

## 模型配置

所有模型路由与凭据均由你 Nimi PC 上的 Nimi Center 统一托管，BentoPDF 不会收集或保存任何第三方模型 API Key：

- **AI PDF 助手（`main`，AI 必选）：** 用于流式摘要、结构化信息提取、双语翻译与基于原文页码引用的问答。
- **扫描 PDF OCR（`ocr`，可选）：** 可选的 Nimi `document.ocr` 视觉识别模型，用于在扫描版 PDF 缺少内嵌文本层时逐页识别文字。

## 数据处理与存储

- **本地 PDF 处理：** 常规 PDF 工具均在浏览器内通过 WebAssembly 与 JavaScript 本地运行，原始 PDF 不会上传至第三方云端服务器。
- **AI 与 OCR 调用：** 仅在你主动触发 AI 分析或 Nimi OCR 时，将当前选中提取的文本或页面图像经由你连接的 Nimi Runtime 发送给所选的本地或云端模型。
- **本地浏览器草稿（离线或连接 Nimi 前）：** 保存的分析笔记仅存在本地浏览器隔离存储（`bentopdf:guest:ai-notes`）中，绝不会静默合并到你的 Nimi PC 账号；你也可以随时导出为 Markdown（`.md`）或纯文本（`.txt`）。
- **Nimi PC 托管存储：** 连接后保存的分析笔记持久化在账号隔离的 Nimi Runtime 托管存储（`bentopdf/ai-notes-v1.json`）中，你可以随时通过**从 Nimi PC 打开**或**保存笔记**按需读写。
- **断连、退出登录与撤权：** 临时断连仅中止在途 AI 流式输出与 OCR 任务，完整保留当前打开的 PDF、生成结果与笔记状态；显式退出登录、撤权或切换账号时会中止在途任务并清空已登录状态的内存笔记缓存。

## 已知限制

- **包体与安全策略边界：** 为满足 Nimi Desktop `managed-web` 包体上限与严格 CSP 策略，Nimi 版本精简移除了体积超限且依赖 `SharedArrayBuffer` 的 LibreOffice WASM Office 转 PDF 工具与 `wasm-vips`（PDF 转 TIFF），以及依赖内嵌 `<iframe>` 的旧版查看器工具（Add Stamps、Form Filler、Sign PDF）；原生 DOM 实现的 **PDF Editor**、**Edit PDF Text**、**Create PDF Form**、**Digital Signature** 及百余项核心本地 PDF 工具均完整可用。
- **可选扩展 WASM 工具：** 依赖 PyMuPDF 或 Ghostscript 的少量高级转换工具默认按需拉取配置的 WASM 模块；基于 PDF-lib、PDF.js、CoherentPDF、QPDF、PDFium 与 Hyper Compress 的核心工具均可完全离线本地运行。
- **桌面端与网页端存储隔离：** Desktop（`managed-web`）与 Hosted Web（`web`）在 Runtime 中拥有独立存储分区，跨端移交笔记请使用导出 Markdown/TXT 功能。

## 帮助与源码

- Nimi 适配仓库：https://github.com/nimiplatform/bentopdf
- 上游开源项目（AGPL-3.0）：https://github.com/alam00000/bentopdf
- 问题反馈与支持：[Nimi Issues](https://github.com/nimiplatform/nimi/issues)
