---
'@docx-editor.dev/core': patch
---

Tables whose rows split the same columns differently now take their column widths from the overlapping cells. When such a table narrows, columns with only merged cells also shrink, and wide merged content spreads across its columns.
