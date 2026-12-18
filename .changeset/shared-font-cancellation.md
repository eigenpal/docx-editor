---
'@docx-editor.dev/fonts': patch
---

Loading many fonts together no longer triggers a Node.js warning about abort listeners. Canceling a request before loading starts prevents the download.
