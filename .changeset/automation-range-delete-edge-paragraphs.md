---
'@docx-editor.dev/editor-api': patch
---

`Range.delete()` and `Range.clear()` across paragraphs keep the first and last paragraphs apart, each with its own formatting, when the range starts inside a paragraph. A range from the start of a paragraph removes the covered paragraphs, so the last paragraph keeps its formatting. Fixes #2410
