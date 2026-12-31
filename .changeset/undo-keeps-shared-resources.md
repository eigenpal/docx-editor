---
'@docx-editor.dev/core': minor
'@docx-editor.dev/pro': minor
---

When you undo a paste in a shared document, a picture, style, footnote, or endnote that another participant's content uses stays in the document. `OoxmlPackage` has an optional `hiddenRelationships` field, which lists the relationships that shared state holds and the document does not show. Fixes #3344
