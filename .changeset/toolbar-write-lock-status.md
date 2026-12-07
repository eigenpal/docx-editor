---
'@docx-editor.dev/core': minor
---

`DocxEditor.Toolbar` shows a short status with the full reason while the editor refuses edits at the selection, so a disabled toolbar says why in any layout. Set the `writeLockStatus` prop to `false` to hide it, or place `DocxEditor.Toolbar.WriteLockStatus` yourself. The packaged editor shows the reason once, in its notice or in the toolbar. Fixes #2613
