---
'@docx-editor.dev/core': patch
'@docx-editor.dev/i18n': patch
---

In suggesting mode, `can()` and `exec()` now give the same `replaceMatch` refusal for a simple field whose result holds more than text, and the reason tells the reader to switch to editing. Fixes #3312
