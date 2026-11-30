---
'@docx-editor.dev/core': patch
---

Removing a link also removes the hyperlink character style from its text, so the text no longer shows the link underline and color. Other formatting stays. A pasted link whose target is refused also loses the style. Fixes #2213
