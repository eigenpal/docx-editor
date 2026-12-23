---
'@docx-editor.dev/core': patch
---

After an edit in a large table cell, Save reuses earlier checks of unchanged nested rows and paragraphs. Other parts of Save still read them.
