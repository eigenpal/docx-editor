---
'@docx-editor.dev/core': patch
---

Text that replaces a field takes the bookmark in the field's result, so links and references to the bookmark still work. Deleting such a field keeps a bookmark that starts or ends outside it, and links, Go To, and `getBookmarkRange` find the correct place of a bookmark in a field. Fixes #3311
