---
'@docx-editor.dev/core': patch
---

`can()` now refuses paste formatting, text edits, links, breaks, notes, and bookmarks inside content-locked content controls with the same `locked` result that `exec()` returns, so these menu items show as disabled. Text edits and run formatting inside data-bound content controls now return `locked` from both, where `exec()` used to report success without a change. `can({ type: 'removeHyperlink' })` also refuses when no link is at the caret. Fixes #2321
