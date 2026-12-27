---
'@docx-editor.dev/core': patch
---

In suggesting mode, inserting or deleting a table column is refused with a reason, because it changed the table without a tracked change. Columns of a table that you inserted as a suggestion can still change. Fixes #3237
