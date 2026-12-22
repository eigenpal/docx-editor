---
'@docx-editor.dev/pro': patch
---

Undo in a collaborative document no longer leaves a tracked paragraph mark on the paragraph above when the undone edit inserted tracked paragraphs and deleted the empty paragraph after them, or inserted a tracked table. Fixes #3076
