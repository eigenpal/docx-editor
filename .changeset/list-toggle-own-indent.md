---
'@docx-editor.dev/core': patch
---

The bullet and numbered list commands now rewrite a paragraph's own indent, so the list level indent applies. A first line at the margin or at the level's marker position takes the level indent, and any other first line keeps its position. Fixes #2560
