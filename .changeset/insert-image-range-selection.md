---
'@docx-editor.dev/core': patch
---

Inserting an image while a non-collapsed text range is selected now succeeds instead of failing as a stale insert target. Selection changes during asynchronous image decoding still abort the insert cleanly, and drawing-targeting commands continue to require a collapsed drawing selection.
