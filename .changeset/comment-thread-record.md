---
'@docx-editor.dev/core': patch
---

Each new comment writes its own thread record to `word/commentsExtended.xml`, so a comment added on the exact range of an existing comment starts its own thread instead of reading back as a reply, in the editor and after save and reopen. A reply keeps its markup beside its own thread, so other DOCX applications also keep a later comment on the same range separate. Fixes #2518
