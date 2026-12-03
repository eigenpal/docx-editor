---
'@docx-editor.dev/core': patch
---

Removing a section break also removes the header and footer parts that only the removed section used, with their relationships and content types. Parts that another section uses stay. Fixes #2369
