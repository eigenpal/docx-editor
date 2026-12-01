---
'@docx-editor.dev/core': patch
---

Host style rules that select painted elements directly, such as `span { letter-spacing: 1px }`, no longer move document text away from the caret, selection, and highlights. Fixes #2224
