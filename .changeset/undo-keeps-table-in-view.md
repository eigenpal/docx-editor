---
'@docx-editor.dev/core': patch
---

Undo and redo keep the changed content in view. The view no longer jumps to the caret on another page after you undo a table border drag, and undo of a table deletion no longer scrolls to the end of the restored table. Fixes #2625
