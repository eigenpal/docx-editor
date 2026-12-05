---
'@docx-editor.dev/core': patch
---

The toolbar's paragraph values, such as alignment, style, spacing, indent, and direction, now skip the table of contents paragraphs that paragraph formats leave unchanged, so Center shows as pressed after Select All and Center. Removing a tab stop over a selection that includes a table of contents is now refused before the write. Fixes #2566
