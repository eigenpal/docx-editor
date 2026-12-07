---
'@docx-editor.dev/core': minor
---

Add a Set numbering value dialog to the context menu of a numbered list item, which restarts the list at a number or continues the previous list. `continueListNumbering` takes an optional `startAt` value, and out-of-range values are refused with `invalidArgs`. Fixes #2628
