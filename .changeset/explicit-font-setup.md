---
'@docx-editor.dev/core': minor
---

The editor prints a console error when the `fonts` option is missing, and accepts `fonts: []` to use no font files on purpose. A new `font.installed` diagnostic and the `installedFontFamilies` snapshot field report families that the reader's computer supplies, and a headless editor now warns that layout is approximate when text has no font file.
