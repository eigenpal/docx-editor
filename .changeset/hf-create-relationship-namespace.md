---
'@docx-editor.dev/core': patch
---

Creating the first header, footer, or watermark in a collaboration room no longer stops the session when the main document part does not declare the relationships namespace, and an undo of that change keeps the namespace that other references use. Fixes #2523
