---
'@docx-editor.dev/fonts': minor
---

`customFonts()` and `googleFonts()` accept `substitute` entries of the form `{ family, match }` that draw a document font in another face, and `googleFonts()` accepts `null` to turn off a built-in substitute. A font source can mark a substitution `match: 'similar'` or `'coverage'`, and the font notice and PDF conversion then report the family.
