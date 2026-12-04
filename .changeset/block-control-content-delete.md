---
'@docx-editor.dev/core': patch
---

Deleting or typing over all the text inside a block content control keeps the control. Backspace and Delete leave its first and last paragraph empty, ready to type into, and an `sdtLocked` control no longer refuses the edit. Fixes #2399
