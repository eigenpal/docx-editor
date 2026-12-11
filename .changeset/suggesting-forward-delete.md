---
'@docx-editor.dev/core': patch
---

Delete in suggesting mode moves the cursor past each character it strikes, so repeated presses strike the following characters instead of stopping after the first. Deleting a word forward and Delete at a paragraph end do the same, and Delete and Backspace step over a paragraph mark that is already deleted or moved.
