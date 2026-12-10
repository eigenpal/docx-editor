---
'@docx-editor.dev/core': patch
---

An exact-height table row that starts a new page no longer keeps the space of the border left on the previous page, so the rows below it sit at the correct height. Fixes #2805
