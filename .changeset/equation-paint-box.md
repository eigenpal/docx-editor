---
'@docx-editor.dev/core': minor
---

An equation's element and the inline or block content-control boundary around it hold every painted part, including fraction parts and italic overhang, so frames drawn around an equation do not cut its glyphs. Equation layout records expose this extent as `paintBox`. Fixes #2519
