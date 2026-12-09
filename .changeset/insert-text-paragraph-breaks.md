---
'@docx-editor.dev/core': patch
---

The `insertText` command starts a new paragraph at each `\n`, `\r`, `\r\n`, or form feed, as `replaceText` and a plain-text paste do, instead of writing the character into run text. Typed right-to-left letters keep their direction, and text with a character that XML 1.0 does not allow is refused with `invalidArgs`.
