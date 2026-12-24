---
'@docx-editor.dev/core': minor
---

Automation text reads and `search` accept the `noMarkup` projection, which shows pending insertions and hides pending deletions. A match in this view answers a model span, which can cover a hidden deletion. `getNoteText`, `getFieldResult`, and `getContentControlText` now refuse an unknown projection, as the other reads do.
