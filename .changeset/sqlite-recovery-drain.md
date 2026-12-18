---
'@docx-editor.dev/pro': patch
---

The [SQLite recovery example](https://www.docx-editor.dev/docs/2.x/pro/collaboration-server#check-your-storage-implementation) retries a delayed drain once and saves accepted edits before shutdown. Update the recovery script in the bridge installation to use this behavior.
