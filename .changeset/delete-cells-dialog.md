---
'@docx-editor.dev/core': minor
---

Backspace over selected table cells deletes whole selected rows or columns at once, and for any other block of cells opens a Delete cells dialog that deletes the rows or the columns that the block spans. React and Vue include the dialog as `DocxEditor.DeleteCellsDialog` and the `deleteCells` popup, and `setDeleteCellsChrome` registers a custom one. Fixes #2456
