---
'@docx-editor.dev/core': minor
---

Equations whose math runs set a color, a highlight, or a font hint, and n-ary operators with hidden limits or the grow property, now render as math instead of plain text. Math runs draw their color and highlight, a hidden empty limit takes no space, and content in a hidden limit still shows in the next limit place or before the operand. Fixes #2233
