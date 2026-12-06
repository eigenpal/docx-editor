---
'@docx-editor.dev/core': minor
---

Add the `localFonts` option and prop, which controls whether the editor uses fonts installed on the reader's computer: `'detect'` (default), `'off'`, or `'read'`. Use `setLocalFonts()` to change it in place, and `localFontAccess()` to read the `local-fonts` permission that `'read'` uses; the editor never shows a permission prompt.
