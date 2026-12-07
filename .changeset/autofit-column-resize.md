---
'@docx-editor.dev/core': minor
---

Dragging a column border or the right table edge in an autofit table starts from the displayed column widths and keeps the table autofit. The other columns keep their widths. The `commitTableColumnDividerResize` and `commitTableRightEdgeResize` commands, and their store operations, take optional `layoutWidthsTwips` for this. Fixes #2621
