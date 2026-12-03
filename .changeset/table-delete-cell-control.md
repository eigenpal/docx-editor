---
'@docx-editor.dev/core': patch
---

Deleting a table row or column no longer fails when the cell that receives the caret starts with a block-level content control or a nested table. Fixes #2414
