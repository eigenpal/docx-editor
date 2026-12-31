---
'@docx-editor.dev/core': patch
---

Text typed or pasted over a content control's placeholder in suggesting mode is now a suggested value inside the control. Accepting it keeps the control and the text, and rejecting it restores the placeholder. In a footnote or endnote, text typed over one of two adjacent placeholders now goes into the selected one. Fixes #3349
