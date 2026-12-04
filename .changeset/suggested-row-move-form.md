---
'@docx-editor.dev/core': patch
---

In suggesting mode, a table row move now saves as a tracked move, with moved paragraph marks and run content in the rows and one named move range for each side, instead of an inserted row and a deleted copy. Moving the arrived rows again moves the proposal. Fixes #2463.
