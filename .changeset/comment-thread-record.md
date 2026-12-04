---
'@docx-editor.dev/core': patch
---

Each new comment writes its own thread record to `word/commentsExtended.xml`, so a comment added on the exact range of an existing comment starts its own thread instead of reading back as a reply, in the editor and after save and reopen. Fixes #2518
