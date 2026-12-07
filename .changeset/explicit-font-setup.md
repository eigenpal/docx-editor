---
'@docx-editor.dev/core': minor
---

An editor without a `fonts` option now prints a console error when a document opens, so apps that omit fonts see a new error. Pass `fonts: []` to use no font files on purpose. The new `font.installed` diagnostic and `installedFontFamilies` snapshot field report families that the reader's computer supplies.
