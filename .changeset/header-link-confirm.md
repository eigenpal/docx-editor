---
'@docx-editor.dev/react': patch
'@docx-editor.dev/vue': patch
'@docx-editor.dev/i18n': patch
---

The header and footer options menu asks for confirmation before Link to previous, because linking deletes the section's own header or footer. The `linkHeaderFooterToPrevious` command still links without asking. Fixes #2488
