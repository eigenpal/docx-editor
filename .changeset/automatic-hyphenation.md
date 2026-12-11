---
'@docx-editor.dev/pro': minor
---

Add the `@docx-editor.dev/pro/hyphenation` module, which hyphenates words at line ends in documents that turn on automatic hyphenation. Your app supplies the patterns of each language with the `patterns` option, and each language loads only when a document needs it. Fixes #2689
