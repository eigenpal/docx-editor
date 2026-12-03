---
'@docx-editor.dev/core': patch
---

New table rows write only the paragraph mark in cells that nobody types in, and the first text in a paragraph that holds only its mark takes the mark's run formatting. Fixes #2421
