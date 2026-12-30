---
'@docx-editor.dev/core': patch
---

Crop, rotate, and flip a picture that keeps its aspect ratio. `a:graphicFrameLocks/@noChangeAspect` (ECMA-376 Part 1 §20.1.2.2.19) keeps the ratio while you size the picture, and no longer locks these edits. `noResize` still locks them.
