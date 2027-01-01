---
'@docx-editor.dev/pro': patch
---

When two people delete overlapping parts of the same text and both undo, the text returns in its original order. Before, the text that followed the deleted part could move into the middle of a word. Fixes #3414
