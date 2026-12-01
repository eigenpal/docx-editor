---
'@docx-editor.dev/core': minor
---

Arrow keys on a selected inline picture put the caret beside it, and a typed character types at the caret instead of being lost. The new `leaveDrawingByOverlayKey` helper gives these keys to the text from focused chrome. Fixes #2231
