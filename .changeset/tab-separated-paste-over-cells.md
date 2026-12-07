---
'@docx-editor.dev/core': patch
---

Text with tab characters, pasted over selected table cells with or without formatting, now fills one part per cell, as other DOCX applications do. Copied cells that are not whole rows now overwrite a selection of whole rows instead of adding rows, and a copy that ends at the start of the next paragraph no longer clears the last selected row. Fixes #2727
