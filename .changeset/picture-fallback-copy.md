---
'@docx-editor.dev/core': patch
---

When a file stores a picture twice, once for applications that read a newer format and once as a fallback, an edit of the picture now changes both copies, and a delete removes both. Before, an application that reads the fallback still showed the picture as it was before the edit. Fixes #3310
