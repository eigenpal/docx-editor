---
'@docx-editor.dev/core': patch
---

A format painter click or a format command that changes nothing in the document no longer adds an undo step, so Undo stays disabled until an edit lands.
