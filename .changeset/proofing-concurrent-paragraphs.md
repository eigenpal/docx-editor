---
'@docx-editor.dev/core': minor
---

A proofing correction can proceed during a text edit in another paragraph. Move custom corrections into the synchronous `adoptPendingSelection(apply)` callback and check removed runs with `typingPending(range)`.
