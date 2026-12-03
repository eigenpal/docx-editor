---
'@docx-editor.dev/core': patch
---

In a collaboration session, removing a header or footer that no other section uses removes its part, relationships, and content-type override for every collaborator. A collaborator who was editing that header or footer returns to the body. Fixes #2387
