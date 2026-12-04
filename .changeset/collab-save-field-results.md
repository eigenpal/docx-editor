---
'@docx-editor.dev/core': patch
---

In a collaboration session, a save refreshes stale `PAGEREF`, `REF`, and `NOTEREF` results the same way as outside a session, so the saved file, every participant, and a participant who joins later show the same result. Fixes #2450
