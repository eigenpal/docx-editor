---
'@docx-editor.dev/core': patch
---

`setSelection` returns `notFound` for a range that names a removed paragraph, and the selection does not move. While a large document opens, page updates no longer move one missing end of a selection to the document start.
