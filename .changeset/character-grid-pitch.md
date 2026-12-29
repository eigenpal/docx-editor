---
'@docx-editor.dev/core': patch
---

Text in sections with a `linesAndChars` document grid now adds the grid's `w:charSpace` after each character. With `w:balanceSingleByteDoubleByteWidth`, Latin letters, ASCII digits, and ASCII spaces add half of it. Runs that turn off `w:snapToGrid` keep their own spacing.
