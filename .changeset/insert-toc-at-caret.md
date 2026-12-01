---
'@docx-editor.dev/core': minor
---

Insert › Table of Contents now places the table of contents at the caret: before the paragraph at its start, after it at its end, and between the two halves of a split paragraph inside its text. The `insertToc` tree op accepts an optional `splitAt` offset for this.
