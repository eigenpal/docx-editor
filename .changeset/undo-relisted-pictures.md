---
'@docx-editor.dev/core': patch
---

In a shared document, undoing an added picture or a text wrap change no longer stops the session when another participant moved, restored, or deleted the picture, or added one at the same time. The undo removes the whole picture or placement, and redo restores it, also after another participant deleted the picture and brought it back. Fixes #3320
