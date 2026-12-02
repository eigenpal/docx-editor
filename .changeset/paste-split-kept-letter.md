---
'@docx-editor.dev/core': patch
---

In a collaboration session, an edit that splits a paragraph, such as a multi-paragraph paste or Enter, gives every replica the same paragraphs as a local edit, and its undo and redo keep every character in place. Fixes #2247
