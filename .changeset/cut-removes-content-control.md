---
'@docx-editor.dev/core': minor
---

Cutting all the text inside an unlocked text content control now removes the control too. A block control leaves an empty paragraph in its place, and an `sdtLocked` control stays, emptied. Fixes #2428.
