---
'@docx-editor.dev/core': patch
---

Backspace, Delete, and Cut over a selection that starts inside a paragraph keep the first and last paragraphs apart, each with its own formatting. A selection from the start of a paragraph removes the covered paragraphs, so the last paragraph keeps its formatting. Fixes #2400
