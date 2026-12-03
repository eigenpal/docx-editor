---
'@docx-editor.dev/core': patch
---

The caret goes after an inserted picture, so typed text follows it. Deleting a selection removes the floating pictures, empty simple fields, tables with vertically merged cells, and whole tables of contents inside it, so Select All then Delete removes the document content. Section breaks stay. Fixes #2301, #2302, #2303
