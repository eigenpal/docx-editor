---
'@docx-editor.dev/core': patch
---

Typed text and the `insertText` command start a new paragraph at each `\n`, `\r`, `\r\n`, or form feed, as `replaceText` and a plain-text paste do, instead of writing the character into run text. Right-to-left letters in that text are marked as right-to-left, as typed text is, and text with a character that XML 1.0 does not allow is refused with `invalidArgs`.
