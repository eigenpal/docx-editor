---
'@docx-editor.dev/core': patch
---

When a table row, table cell, or block content control shows a placeholder in the standard placeholder style in one paragraph and holds normal text in another, typing in one of them now keeps the other. Suggestions over a placeholder now replace all of it, and rejecting them makes it a placeholder again, also when the placeholder has no placeholder style. Fixes #3475, #3477, and #3478
