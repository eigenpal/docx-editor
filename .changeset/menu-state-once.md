---
'@docx-editor.dev/react': patch
---

Context menu hooks reuse selection results across renders. The numbering dialog reads its initial value once during component setup.
