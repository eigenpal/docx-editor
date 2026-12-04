---
'@docx-editor.dev/core': minor
---

`snapshot().writeLock` reports why the editor refuses edits at the selection, with a stable code, and the editor announces each new state to assistive technology. The packaged React and Vue editors show it in a notice that `writeLockNotice` configures, and refused writes into data-bound content explain themselves. Fixes #2315
