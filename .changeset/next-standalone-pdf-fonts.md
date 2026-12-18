---
'@docx-editor.dev/docx-to-pdf': patch
---

For [standalone Next.js deployments](https://www.docx-editor.dev/docs/2.x/export/pdf/integrations#deploy-with-nextjs), include the entire optional `@docx-editor.dev/fonts-cjk` package. Otherwise, PDF export can omit Chinese, Japanese, and Korean characters or fail in strict mode.
