---
'@docx-editor.dev/core': patch
---

`replaceDocument` and edit-mode document refreshes report `changed: false` and add no undo step when the file holds the open document in another XML form, such as the editor's own saved file. Fixes #2447
