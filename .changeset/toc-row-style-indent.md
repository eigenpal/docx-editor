---
'@docx-editor.dev/pro': patch
---

Inserted and refreshed table of contents rows carry only their TOC1 to TOC9 paragraph style, so the styles set the level indent, spacing, and alignment. A refresh no longer keeps the direct paragraph formatting of the old rows. Fixes #2374
