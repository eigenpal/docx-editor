---
'@docx-editor.dev/core': patch
---

A table hover control that the editor would refuse now shows as unavailable, with the reason as its tooltip and accessible description. A refused edit from a hover control, a border drag, or the table handle now sets `snapshot().lastRejection` and is announced in the reader's language. Fixes #2352
