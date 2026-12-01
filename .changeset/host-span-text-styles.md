---
'@docx-editor.dev/core': patch
---

Host style rules that select painted elements directly, such as `span { letter-spacing: 1px }` or `a { padding: 0 4px }`, no longer move document text away from the caret, selection, and highlights. Review classes (`spanClassName`) can no longer add margins, padding, or borders to painted text. Fixes #2224
