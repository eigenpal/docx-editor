---
'@docx-editor.dev/core': patch
---

The `setContentControlValue` command now adds a tracked change in suggesting mode, as the control's own menu does. If the control cannot hold a suggested value, `can()` and `exec()` return the same refusal. Fixes #3340
