---
'@docx-editor.dev/core': patch
---

A line no longer breaks at a space before a closing mark such as `:`, `;`, `!`, `?`, `,`, `.`, `)`, or `%`. The mark wraps with the word before the space, as in French `mot :`, and an automatic table column is wide enough for both. A space before a leader such as `.....` still breaks.
