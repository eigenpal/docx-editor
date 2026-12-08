---
'@docx-editor.dev/core': patch
---

Row moves keep repeating header rows at the top of their table: body rows stay below them, and header rows move only among themselves. A row that moves down into a table with header rows lands below them, and moving it up again takes it back out past them. Fixes #2600
