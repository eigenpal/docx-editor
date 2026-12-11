---
'@docx-editor.dev/core': patch
---

Removing a content control whole also removes a tracked change (`w:ins`, `w:del`, `w:moveFrom`, or `w:moveTo`) that held only that control, including a deletion inside an insertion. The empty tracked change no longer stays as a review item with no text.
