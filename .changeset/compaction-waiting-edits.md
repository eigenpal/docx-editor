---
'@docx-editor.dev/pro': patch
---

Room compaction keeps the stored state while it holds an edit that waits for a missing update. Previously, the compacted room lost that edit.
