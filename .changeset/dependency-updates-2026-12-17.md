---
'@docx-editor.dev/core': patch
---

Update `fflate` to 0.8.4. If ZIP headers specify impossible compression sizes, opening the file returns `inflate-error` instead of `too-large`.
