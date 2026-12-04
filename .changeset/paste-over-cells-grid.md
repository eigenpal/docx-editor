---
'@docx-editor.dev/core': patch
---

Pasting text over several selected table cells puts the text into every selected cell. Text with line breaks and tabs fills the cells as a grid, one line per row and one tab-separated value per column. Formatted text keeps its formatting in each cell, one pasted paragraph per row, and a pasted table fills each cell with the content and formatting of its source cell. Fixes #2454.
