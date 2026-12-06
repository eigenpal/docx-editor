---
'@docx-editor.dev/core': patch
---

A variable font file now measures and paints at the weight of each font source, so the caret and line breaks match the painted text. A face whose shaping rules are only in AAT tables, or that has an axis the browser sets from the text size or style, is measured by the browser that paints it and reported with the `unsupportedFace` font error.
