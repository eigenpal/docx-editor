---
'@docx-editor.dev/pro': minor
---

`parseTexPatterns()` and `parseHyphenDic()` read TeX hyphenation pattern files and hyphen dictionaries into the data that the `patterns` option of the hyphenation module takes, and refuse features that the engine cannot apply. Each bundled hyphenation language now ships once, with its notice, instead of once for each module format.
