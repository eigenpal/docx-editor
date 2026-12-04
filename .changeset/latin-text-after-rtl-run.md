---
'@docx-editor.dev/core': minor
---

Latin letters typed right after or inside right-to-left text now go in a run without `w:rtl` and `w:cs`, so they keep the regular font, size, and direction. The run keeps its other formatting. Fixes #2426.
