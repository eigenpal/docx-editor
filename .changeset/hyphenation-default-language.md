---
'@docx-editor.dev/core': minor
---

Text that names no language can now hyphenate in a language that you choose, with the `defaultLanguage` option of `hyphenationModule()` and of exports. `blankDocumentBytes({ language })` gives a new document a language, and `inspectHyphenationSupport()` reports the default language of a document.
