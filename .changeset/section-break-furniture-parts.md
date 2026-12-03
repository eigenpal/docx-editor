---
'@docx-editor.dev/core': patch
---

Removing a section break also removes the header and footer parts that only the removed section used, with their relationships, content types, and the pictures that only those parts showed. Parts and pictures that another section or the body uses stay. Fixes #2369
