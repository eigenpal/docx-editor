---
'@docx-editor.dev/core': patch
---

Saving no longer adds an undo step when it refreshes stale REF and PAGEREF field results, so the first undo after a save reverses the last edit. Fixes #2498
