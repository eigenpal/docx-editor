---
'@docx-editor.dev/core': patch
---

Accepting a tracked table row move now removes the source rows, and rejecting it removes the destination rows, or the destination table after a move at the table edge. A decision on one change of the move decides the whole move. Fixes #2455.
