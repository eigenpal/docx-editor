---
'@docx-editor.dev/core': patch
---

Backspace and Delete remove an emoji whole, also when it is more than one UTF-16 unit (a surrogate pair, a skin-tone sequence, a flag). Delete removes a letter with its combining marks, and Backspace removes one combining mark, such as a vowel sign or an accent, without its base letter. Arrow keys step over an emoji or a marked letter and do not put the caret inside it.
