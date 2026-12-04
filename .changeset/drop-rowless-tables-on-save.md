---
'@docx-editor.dev/core': patch
---

Saving leaves out a table with no rows, such as one that two collaborators empty by deleting its last rows at the same time. Fixes #2441
