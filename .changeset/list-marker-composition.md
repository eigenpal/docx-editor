---
'@docx-editor.dev/core': patch
---

Composition with an input method at the start of an empty list item, or of the empty paragraph after a list item, keeps every composed character. The core stylesheet now draws list marker text, so pages from `paintSemanticLayout` need that stylesheet to show their markers. Fixes #2227
