---
'@docx-editor.dev/core': patch
---

Apply a document refresh update with `mode: 'edit'` faster on long documents. An update without change locations no longer lays out every page before it returns. Fixes #2325
