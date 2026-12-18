---
'@docx-editor.dev/docx-to-markdown': patch
---

For Markdown conversion in Next.js, add `@docx-editor.dev/docx-to-markdown` to `serverExternalPackages`. Leave `@docx-editor.dev/core` out so Turbopack can bundle the editor stylesheet without warnings.
