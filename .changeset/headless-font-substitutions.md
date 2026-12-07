---
'@docx-editor.dev/core': patch
---

An editor without a canvas now lists the document font families that have no font file in `snapshot().fontSubstitutions`, so a host can read them when a `font.missing` diagnostic arrives. Fixes #2745
