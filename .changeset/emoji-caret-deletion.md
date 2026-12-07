---
'@docx-editor.dev/core': patch
---

Backspace and Delete remove an emoji whole, also when it is more than one UTF-16 unit (a surrogate pair, a skin-tone sequence, a flag). Before, they removed half a surrogate pair, the store refused the edit, and the key did nothing. Arrow keys step over an emoji and do not put the caret inside it. A keyboard deletion range that covers one emoji deletes only that emoji.
