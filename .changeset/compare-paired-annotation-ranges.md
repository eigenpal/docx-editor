---
'@docx-editor.dev/pro': patch
---

Document compare keeps bookmark and comment ranges paired, and keeps each comment's reference, when an input deletes content or a table row that holds a range marker or when a comment range ends between two blocks. Fixes #2697
