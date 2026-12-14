---
'@docx-editor.dev/fonts': minor
---

Custom and hosted font sources accept `{ family, match }` substitutes, and hosted sources accept `null` to disable a built-in substitute. PDF and Markdown converters export `customFonts` and `createPackagedFileFetch` and report `font-substitution` when text widths differ.
