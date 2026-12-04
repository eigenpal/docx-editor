---
'@docx-editor.dev/core': patch
---

A header or footer that one participant creates in a collaboration session now saves the same paragraph identity attributes (`w14:paraId` and `w14:textId`) on every replica, as body paragraphs do. Fixes #2511
