---
'@docx-editor.dev/core': patch
---

Removing a section break, or replacing the body's blocks, also removes the header and footer parts that only the removed sections used, with their relationships, content types, and the pictures, charts, and embedded objects that only those parts used. Parts that another section or the body uses stay, and a collaborator who edits a removed header or footer returns to the body. Fixes #2369
