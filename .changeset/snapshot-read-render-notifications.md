---
'@docx-editor.dev/core': patch
---

Editor reads that land buffered typing, such as `snapshot()`, `isActive()`, and `getCurrentPage()`, notify listeners after the read returns. A component that reads editor state while it renders no longer updates other components during that render.
