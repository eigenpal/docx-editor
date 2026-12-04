---
'@docx-editor.dev/core': patch
---

`can({ type: 'insertHyperlink' })` now refuses an empty bookmark name, a relative or blank address, a scheme outside the allowlist, and empty or invalid link text, with the same reason that `exec()` returns. Fixes #2357
