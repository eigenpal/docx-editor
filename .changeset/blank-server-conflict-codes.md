---
'@docx-editor.dev/editor-api': minor
---

`DocxEditor.createServer('blank')` opens the standard blank template, which `@docx-editor.dev/core/automation` also exports as `blankDocumentBytes()`. `ConflictingChanges` refusals for two edits in one paragraph carry `edit.tracked-paragraph-conflict` or `edit.paragraph-conflict` in `debugInfo.innerError.code`, and errors print as `DocxEditorError` in Node without empty optional fields.
