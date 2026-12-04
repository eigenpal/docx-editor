---
'@docx-editor.dev/core': patch
---

A text selection from inside one table cell into another cell, from Shift+Arrow keys, Shift+click, `setSelection`, or undo, selects the rectangle of cells between them, as a drag does. Delete and Cut clear those cells and keep the rows. Fixes #2456
