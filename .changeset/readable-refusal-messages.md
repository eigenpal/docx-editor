---
'@docx-editor.dev/core': minor
'@docx-editor.dev/docx-to-pdf': minor
'@docx-editor.dev/docx-to-markdown': minor
'@docx-editor.dev/pro': minor
---

Refusal messages from PDF export, Markdown export, and document compare state the cause in plain words and name the limit that the input exceeds, and an encrypted or password-protected file is refused as a compound file (CFB). The new `describeDocumentRejection` function gives the same text for a refused package read, and `PdfWorkLimitError` reports the budget it exceeds. The `docx-to-pdf` reference states the correct default `displayMode`, `'all-markup'`. Fixes #2692 and #2695
