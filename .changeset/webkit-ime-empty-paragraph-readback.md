---
'@docx-editor.dev/core': patch
---

Recover committed IME text from `compositionend.data` when WebKit prunes an emptied paragraph container out of `[data-paragraph-id]` during `deleteCompositionText`.
