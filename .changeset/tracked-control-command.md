---
'@docx-editor.dev/core': patch
---

The `setContentControlValue` command now adds a tracked change in suggesting mode, as the control's own menu does. Accepting a value suggested over an inline control's placeholder keeps the control and the value. Suggesting over a placeholder in a shared document keeps the control's other properties. Fixes #3340
