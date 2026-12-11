---
'@docx-editor.dev/core': patch
---

The editor and PDF export stop highlight, shading, underline, and strikethrough at the last visible character of a line. PDF export also draws adjacent highlights without a gap and keeps the highlight of a symbol character level with the text beside it. Fixes #2824. Fixes #2825.
