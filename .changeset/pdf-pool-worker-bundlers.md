---
'@docx-editor.dev/docx-to-pdf': patch
---

Next.js builds with Turbopack succeed again when they import the converter. In 2.45.0, the worker pool named its worker file in a form that made Turbopack read the package's type declarations as code, so `next build` failed.
