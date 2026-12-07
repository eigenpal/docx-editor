---
'@docx-editor.dev/core': patch
---

The format painter copies character formatting only from a caret or a part of a paragraph, so a word you paint in a list item keeps its numbering. A caret in an empty paragraph, or a selection of a whole paragraph, still copies paragraph formatting. Fixes #2608
