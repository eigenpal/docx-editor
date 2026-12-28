---
'@docx-editor.dev/core': patch
---

In suggesting mode, `Paragraph.delete()`, `Range.delete()`, `Range.clear()`, `Body.clear()`, and `insertText(text, 'Replace')` in the browser editor API record paragraph removals as tracked changes that you can accept or reject, also when `changeTrackingMode` is `Off`. A removal that has no tracked form, such as the last paragraph of a story, refuses with `NotSupported` instead of deleting content.
