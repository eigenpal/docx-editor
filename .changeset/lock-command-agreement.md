---
'@docx-editor.dev/core': patch
---

Use `can()` to disable commands that `exec()` refuses in locked or data-bound content controls. Both methods also refuse `removeHyperlink` when the caret has no link. Fixes #2321
