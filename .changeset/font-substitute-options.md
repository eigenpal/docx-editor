---
'@docx-editor.dev/fonts': minor
---

`customFonts()` and `googleFonts()` accept `substitute` entries of the form `{ family, match }` that draw a document font in another face, and `googleFonts()` accepts `null` to stop loading a built-in substitute. The editor's font notice, PDF conversion, and Markdown conversion report a substitute marked `similar` or `coverage` with one shared rule, and accept a font source substitution without `match` as one with the same widths, so strict PDF conversion no longer refuses it.
