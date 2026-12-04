---
'@docx-editor.dev/core': minor
---

The table context menu reads "Delete rows" and "Delete columns" when the selection covers several rows or columns. `snapshot().table` adds `selectedRows` and `selectedColumns`, which count the rows and columns those commands delete. Fixes #2322
