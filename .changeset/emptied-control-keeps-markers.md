---
'@docx-editor.dev/core': patch
---

Removing or emptying a content control, by a deletion, a typed replacement, a value write, or accepting or rejecting a tracked change, keeps each bookmark, comment, or permission range end inside it whose other end is outside the removed content. This includes ends inside nested controls and links. The emptied control still shows its placeholder.
