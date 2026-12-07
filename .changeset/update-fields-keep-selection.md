---
'@docx-editor.dev/core': patch
---

Updating fields keeps the selection, a cell selection, and an armed caret format in place. A caret in a table of contents that the update rebuilds moves to its first row, or next to the table when it has no rows. Undo of the update restores a caret or a selection inside one paragraph. An update that writes one part and is refused for another succeeds with `changed: true` and reports the refused part in `snapshot().lastRejection`.
