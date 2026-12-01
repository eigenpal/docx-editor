---
'@docx-editor.dev/core': patch
---

Composition with an input method keeps every composed character, and keeps it in place, in an empty list item, in an empty paragraph that shows its paragraph mark or a section break label, on the line after a shown line break, and after a field result or note reference that ends a paragraph. List numbers and formatting marks look the same as before and need no extra stylesheet. Fixes #2227
