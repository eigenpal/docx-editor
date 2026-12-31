---
'@docx-editor.dev/core': patch
---

When a file stores a picture twice, once for applications that read a newer format and once as a fallback, a change of its image, crop, rotation, size, position, wrap, or alt text now applies to both copies, and a delete removes both. Before, an application that reads the fallback still showed the old picture. Fixes #3310
