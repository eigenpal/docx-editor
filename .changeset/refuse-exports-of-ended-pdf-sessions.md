---
'@docx-editor.dev/docx-to-pdf': patch
---

If the `signal` passed to `openDocumentForExport` aborts while `exportPdfFrom` still needs pictures, the export now throws `ExportResourceError` with the code `aborted`, or `disposed` if you dispose the session. It no longer returns a PDF without those pictures or reports them as unsupported.
