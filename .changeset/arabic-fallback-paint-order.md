---
'@docx-editor.dev/core': patch
---

Arabic text that draws in a glyph fallback face now paints in the same face that layout measured, so its letters join and the line keeps its laid-out width. Fixes #2635
