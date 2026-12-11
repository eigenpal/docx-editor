---
'@docx-editor.dev/core': patch
---

Removing or emptying a content control, and accepting a tracked deletion or rejecting a tracked insertion, keep each bookmark, comment, or permission range end in the removed content whose other end is outside it, also inside nested controls and links. An emptied control still shows its placeholder.
