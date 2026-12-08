---
'@docx-editor.dev/core': minor
---

With `localFonts: 'read'`, the font notice offers an Allow font access button while the reader can still grant the `local-fonts` permission, so the editor can measure installed fonts from their files. Hosts can hide the button with `fontAccessButton: false`, render their own with the new font notice context fields, or call `editor.requestLocalFontAccess()` from a click, and `snapshot().localFontAccess` reports the permission state. In `'read'` mode, a custom font notice can now render with an empty `fonts` list when it offers access for installed families; set `fontAccessButton: false` to keep it to substituted families.
