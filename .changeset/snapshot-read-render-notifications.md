---
'@docx-editor.dev/core': patch
---

A snapshot read that lands buffered typing notifies listeners after the read returns. A component that reads editor state while it renders no longer updates other components during that render.
