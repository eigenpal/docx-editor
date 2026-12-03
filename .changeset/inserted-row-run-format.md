---
'@docx-editor.dev/core': patch
'@docx-editor.dev/editor-api': patch
---

New table rows and columns take the run formatting of the first character in each source cell, so text typed or written into them matches the row or column they come from. An empty source cell gives its own paragraph mark formatting, and a first character in a link, field, or note reference gives none. Fixes #2312
