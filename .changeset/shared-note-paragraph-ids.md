---
'@docx-editor.dev/core': patch
---

A footnote or endnote that one participant adds in a collaboration session now saves the same paragraph identity attributes (`w14:paraId` and `w14:textId`) on every replica, including the separator paragraphs of a new notes part. Fixes #2525
