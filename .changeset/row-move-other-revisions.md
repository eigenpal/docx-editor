---
'@docx-editor.dev/core': patch
---

In suggesting mode, a table row that holds another author's pending insertion or formatting change, or a block content control, now moves as a tracked move, and the other author's change stays pending. A tracked row move whose cell holds a block content control is now recognized, so accepting or rejecting it removes one whole row. Fixes #2476. Fixes #2477.
