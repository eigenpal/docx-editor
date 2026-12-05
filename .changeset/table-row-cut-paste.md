---
'@docx-editor.dev/core': patch
---

Copied whole table rows pasted at a caret in a table cell now go above the caret's row in the same table, with their own row and cell properties, instead of a nested table. A cut of whole table rows now removes the rows, as Delete row does, so cut and paste move rows. Fixes #2539. Fixes #2540.
