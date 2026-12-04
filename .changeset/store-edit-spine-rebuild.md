---
'@docx-editor.dev/core': patch
---

A formatting command over a whole long document, such as tracked Bold after Select All, applies its run changes faster: each change now costs the depth of the document tree, not the number of paragraphs in the body. Fixes #2377
