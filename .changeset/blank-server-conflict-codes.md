---
'@docx-editor.dev/editor-api': minor
---

`DocxEditor.createServer('blank')` opens the standard blank template, and `ConflictingChanges` refusals name the paragraph rule in `debugInfo.innerError.code` (`edit.tracked-paragraph-conflict` or `edit.paragraph-conflict`). Errors print as `DocxEditorError` in Node without empty optional fields.
