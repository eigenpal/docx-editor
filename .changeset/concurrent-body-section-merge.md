---
'@docx-editor.dev/pro': minor
---

Breaking collaboration upgrade (format `docx-collaboration:1.6.6.1`): when participants change the page setup or add a header at the same time in a document with no final section properties, every change is kept and saved, and the section properties stay the last part of the body. Concurrent first margin edits keep each changed side, and a section no longer saves with a repeated element. Export saved rooms with your current release and reseed them, as described in [Upgrade rooms to format 1.6.6.1](https://www.docx-editor.dev/docs/2.x/pro/collaboration-versions#upgrade-rooms-to-format-1661). Fixes #2679
