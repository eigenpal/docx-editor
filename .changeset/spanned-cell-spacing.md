---
'@docx-editor.dev/core': patch
---

Fixed-layout tables with cell spacing and an automatic width now count the spacing inside merged cells once. Cells after a merged cell no longer shift right, and the table keeps its grid width.
