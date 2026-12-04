---
'@docx-editor.dev/core': patch
---

In suggesting mode, table rows that hold other tracked changes or block content controls now move as a tracked move. Another author's insertions stay pending where the rows were and are accepted when the move is rejected, tracked deletions are dropped, rows with your own insertion move as inserted and deleted rows, and rows with a content-locked control move with an untracked destination. Changing the author of a moved content control now updates its move markers. Fixes #2476. Fixes #2477.
