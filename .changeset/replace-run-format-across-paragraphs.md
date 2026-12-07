---
'@docx-editor.dev/core': patch
---

`Range.insertText(text, 'Replace')` across paragraphs gives the new text the run properties of the first replaced character, as a replacement inside one paragraph does. Fixes #2606
