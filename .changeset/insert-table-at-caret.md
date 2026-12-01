---
'@docx-editor.dev/core': minor
---

Insert › Table now places the table at the caret: before the paragraph at its start, after it at its end, and between the two halves of a split paragraph inside its text. The `insertTable` tree op accepts an optional `splitAt` offset for this. Fixes #2229
