---
'@docx-editor.dev/core': patch
---

The review queue and the revision collection list a tracked table row move as two changes, one for the destination rows and one for the source rows. A moved row that holds a nested table is also recognized as moved, so a decision removes the whole row. Fixes #2461. Fixes #2462.
