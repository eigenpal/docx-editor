---
'@docx-editor.dev/core': minor
---

The paragraph style list shows the default style and the document's quick styles first, in their priority order. It hides hidden styles, and semi-hidden styles that the selection does not use. `Editor.getDocumentStyles()` reports `quickStyle`, `uiPriority`, `semiHidden`, and `hidden` for each style. Fixes #2638
