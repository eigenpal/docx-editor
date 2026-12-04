---
'@docx-editor.dev/core': minor
---

Pasting a table over whole selected table rows now inserts the pasted rows above the first selected row, in the same table, and the pasted table's properties apply. A table with a different table style splits the selected table instead, and suggesting mode proposes the pasted rows as insertions. Fixes #2479.
