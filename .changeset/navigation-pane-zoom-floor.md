---
'@docx-editor.dev/core': patch
'@docx-editor.dev/react': patch
'@docx-editor.dev/vue': patch
---

Opening the navigation pane under a fitted zoom now settles on one zoom. The zoom no longer alternates between two values when the page reaches the 50% floor, or when `maxZoom` is not a finite number. Fixes #2289
