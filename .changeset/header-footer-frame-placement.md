---
'@docx-editor.dev/core': patch
---

Header and footer text frames now keep their frame position in more cases: empty frames, frames positioned against the page or the margin, frames with indents or spacing, frames from a paragraph style, and frames next to floating objects. A frame that keeps text off its sides moves the header lines it crosses below it.
