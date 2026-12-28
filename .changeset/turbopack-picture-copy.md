---
'@docx-editor.dev/core': patch
---

Copying, cutting, or right-clicking a selected picture works in Next.js apps built with Turbopack. These actions failed with a `ReferenceError`, and a right-click replaced the page with an error screen. Fixes #3244
