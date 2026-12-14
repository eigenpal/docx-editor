---
'@docx-editor.dev/fonts': minor
---

`customFonts()` and `googleFonts()` accept `{ family, match }` substitutes, and `googleFonts()` accepts `null` to disable a built-in substitute. PDF and Markdown converters export `customFonts` and `createPackagedFileFetch` and report `font-substitution` for text substitutes with different widths.
