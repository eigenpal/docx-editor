---
'@docx-editor.dev/pro': patch
---

In a collaboration session, undo keeps text that it lost after a peer split, joined, or deleted the paragraphs that the undone edit changed, and restores paragraph order after a peer splits a pasted paragraph. Fixes #2283, Fixes #2284, Fixes #2285.
