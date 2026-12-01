---
'@docx-editor.dev/core': minor
---

Arrow keys on a selected inline picture put the caret beside it, and pasted text or a pasted image replaces an inline picture that you select. A typed character, Enter, or composed text leaves a selected picture selected, typed text on a selected text box goes after its text, and the new `leaveDrawingByOverlayKey` helper gives these keys to the text from focused chrome. Fixes #2231
