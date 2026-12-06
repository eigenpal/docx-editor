---
'@docx-editor.dev/core': minor
---

A face that a font source declares but fails to load now falls back instead of using another weight or style of its family, so regular text no longer measures, paints, or exports in the bold face. `onFontError` reports each failed face once per load, and the failure records of `packagedFonts()` and `googleFonts()` name the failed face in a new `request` field. Fixes #2598
