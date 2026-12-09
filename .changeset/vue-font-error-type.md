---
'@docx-editor.dev/vue': patch
---

`DocxEditorRoot` types the `fontError` event payload as `EditorFontError`, so a `@font-error` handler can read `code` and `message` without a cast.
