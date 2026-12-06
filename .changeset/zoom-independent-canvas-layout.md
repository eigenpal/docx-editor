---
'@docx-editor.dev/core': patch
---

Line and page breaks stay in place when the reader zooms, also for fonts that the editor has no font file for, and a zoom change repaints the pages without laying out the document again. The line height of such a font now equals the one measured from its file, so some documents break pages in slightly different places than before. Fixes #2578
