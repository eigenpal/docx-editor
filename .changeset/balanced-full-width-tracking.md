---
'@docx-editor.dev/core': patch
---

With `w:balanceSingleByteDoubleByteWidth`, character spacing now counts twice after full-width East Asian characters, except Hangul. A single space next to a tab or after a line break now takes the balanced width.
