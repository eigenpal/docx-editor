---
'@docx-editor.dev/core': patch
---

Replacing a picture that also has an SVG version now removes the old SVG from the saved document, so other applications show the new picture. Replacing or deleting a picture also removes every image file that only this picture used. Fixes #3308
