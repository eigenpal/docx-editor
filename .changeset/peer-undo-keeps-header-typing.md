---
'@docx-editor.dev/core': patch
'@docx-editor.dev/pro': patch
'@docx-editor.dev/i18n': patch
---

In a collaboration session, an undo no longer removes a header or footer that another participant typed in since it was created or unlinked, and says why. A table cell selection keeps the cells that are left after another participant deletes rows or columns. Fixes #2490. Fixes #2491
