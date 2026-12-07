---
'@docx-editor.dev/core': minor
---

Add a Set numbering value dialog to the context menu of a numbered list item. It starts a new list at a number, or continues the previous list and skips to a number, and `continueListNumbering` takes a `startAt` value for the same. A restart or continue with a value out of range now refuses with `invalidArgs`. Fixes #2628
