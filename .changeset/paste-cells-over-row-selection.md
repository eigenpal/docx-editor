---
'@docx-editor.dev/core': patch
---

Cells copied by a drag and pasted over the cells of selected rows replace the cell contents and keep the target cell properties, such as fill and width. Rows copied as rows and pasted over rows selected as rows still go above them. Fixes #2751
