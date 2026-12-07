---
'@docx-editor.dev/core': patch
---

A text drag that moves or copies selected text now commits one write and lays out the document once, without an HTML round trip. In a collaboration session, a move still makes two writes. Fixes #2743
