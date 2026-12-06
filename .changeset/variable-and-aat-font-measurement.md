---
'@docx-editor.dev/core': minor
---

A variable font file now measures, paints, and exports to PDF at the weight of each font source, so the caret and line breaks match the painted text. A face whose shaping rules are only in `morx`, `kerx`, or `trak` tables, or that has an axis the browser sets from the text size or style, is measured by the browser that paints it and reported with the new `browserMeasuredFace` font notice (`font.browser-measured`). Fixes #2588
