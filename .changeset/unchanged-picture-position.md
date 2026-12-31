---
'@docx-editor.dev/core': patch
---

The `setImagePosition` and `setImageProperties` commands now return `changed: false` and add no undo step when the picture already has that position. A move of a picture that uses page coordinates with `simplePos="true"` now moves the picture. Fixes #3313
