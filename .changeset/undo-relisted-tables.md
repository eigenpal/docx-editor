---
'@docx-editor.dev/core': patch
---

In a shared document, undoing an added table, row, or column removes it completely when another participant moved or restored it, instead of leaving rows without cells. This includes rows that others put in the table, and redo restores them. Saved files leave out tables whose rows have no cells.
