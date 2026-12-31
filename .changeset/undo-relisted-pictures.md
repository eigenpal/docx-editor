---
'@docx-editor.dev/core': patch
---

In a shared document, undoing an added picture or a text wrap change no longer stops the session when another participant moved the picture, restored it, or changed its wrap again. The undo removes the whole picture or placement, and redo restores it. Fixes #3320
