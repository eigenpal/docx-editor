---
'@docx-editor.dev/core': patch
---

The editor paints a format over a long document sooner. The font request after an edit waits for the next paint, and the write-lock announcement no longer finishes the background layout pass.
