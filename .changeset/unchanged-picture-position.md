---
'@docx-editor.dev/core': patch
---

The `setImagePosition` command now returns `changed: false` and adds no undo step when the picture already has that position. A move of a picture that uses page coordinates with `simplePos="true"` now moves the picture. Fixes #3313
