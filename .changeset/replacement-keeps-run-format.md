---
'@docx-editor.dev/core': patch
---

Text typed, composed, or pasted as plain text over a selection keeps the font, size, and other run formatting of the first character it replaces, also when the selection covers the whole paragraph. Fixes #2311
