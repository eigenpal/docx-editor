---
'@docx-editor.dev/core': patch
---

Removing a struck content control whole also removes the tracked deletion (`w:del`) that held only that control. The empty deletion no longer stays as a review item with no text.
