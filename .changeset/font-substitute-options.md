---
'@docx-editor.dev/fonts': minor
---

`customFonts()` and `googleFonts()` accept `substitute` entries of the form `{ family, match }` that draw a document font in another face, and `googleFonts()` accepts `null` to stop loading a built-in substitute. The editor's font notice, PDF conversion, and Markdown conversion now report the same families with the same text, and Markdown conversion adds the `font-substitution` warning code. The PDF and Markdown converters export `customFonts` and `createPackagedFileFetch`. PDF conversion defaults to `fidelityPolicy: 'best-effort'` and returns diagnostics; pass `fidelityPolicy: 'strict'` to refuse unsupported content. Strict PDF conversion refuses a text face of other widths, such as Liberation Serif for Georgia, reports the CJK, mathematics, symbol, Arabic, and emoji fallback faces as information, and accepts a font source substitution without `match`.
