---
'@docx-editor.dev/core': minor
'@docx-editor.dev/react': minor
'@docx-editor.dev/vue': minor
---

The table context menu has a Select submenu with Select cell, Select column, Select row, and Select entire table. The `selectTableRegion` command now selects a `cell`, `row`, or `column` region, and the new `ContextMenu.SelectCell`, `SelectColumn`, `SelectRow`, and `SelectSubmenu` parts let hosts place these rows. Fixes #2493
