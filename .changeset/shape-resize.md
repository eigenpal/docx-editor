---
'@docx-editor.dev/pro': patch
---

Shapes, lines, and groups resize like text boxes: drag a handle, or set a size in Image properties or with `setImageProperties`. The new size is saved to the shape's frame, its own geometry, and its legacy VML copy. Turned shapes do not resize. Fixes #2299
