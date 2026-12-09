---
'@docx-editor.dev/pro': minor
---

Add `browserSpellcheckModule()` to `@docx-editor.dev/pro`. With it, the browser spellchecker and proofing extensions such as Grammarly, LanguageTool, and Harper check the document, and an accepted fix becomes an ordinary edit with undo, tracked changes, and collaboration. Painted text carries each run's language (`w:lang`) as `lang` and its no-proofing setting (`w:noProof`) as `spellcheck="false"`, and without the module the editor repaints text that an extension writes into the page.
