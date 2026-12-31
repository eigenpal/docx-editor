---
'@docx-editor.dev/editor-api': patch
---

`Range` edits that replace or delete text in a field no longer remove a picture or an equation that the field also holds and `range.text` does not show. They fail with `NotSupported` and the diagnostic code `edit.field-structure`.
