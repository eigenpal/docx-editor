---
'@docx-editor.dev/core': patch
---

Clearing the value of a data-bound content control no longer removes the paragraph, table cell or table row inside other controls that show the same value. The same applies when a document opens with an empty bound value. Those controls show their placeholder and keep their formatting for the next value.
