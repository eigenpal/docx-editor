---
'@docx-editor.dev/core': minor
---

List markers, footnote marks, and endnote marks show custom zero-padded number formats, such as `0001, 0002, 0003, ...`, including list levels that store the format in `mc:AlternateContent`. `NumberingLevel` and the note properties gain an optional `format` member, and `formatNumFmt` takes the format as an optional third argument. Fixes #2245
