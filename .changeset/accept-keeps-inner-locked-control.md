---
'@docx-editor.dev/core': patch
---

Emptying a content control by a deletion, or by accepting or rejecting a tracked change, keeps a control inside it that is locked against removal, such as `sdtLocked`. The locked control shows its placeholder, and the outer control shows no placeholder of its own.
