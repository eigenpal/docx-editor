---
'@docx-editor.dev/core': patch
---

The toolbar shows the correct state after a format over a whole long document. When the pages after the screen finish layout in the background, the editor notifies again, so `snapshot()`, `isActive()`, and the toolbar buttons describe the formatted text. Fixes #2565
