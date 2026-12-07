---
'@docx-editor.dev/core': patch
---

`customFonts()` now downloads only the faces that the document's text uses, and downloads other faces when text starts to use them. Every configured family still appears in the font picker before any download. Fixes #2740
