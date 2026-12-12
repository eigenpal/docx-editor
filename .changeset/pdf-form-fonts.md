---
'@docx-editor.dev/core': patch
---

PDF exports use less memory when forms need several fallback fonts. Text layout and PDF painting create fewer copies of glyph data.
