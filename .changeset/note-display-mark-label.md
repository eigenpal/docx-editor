---
'@docx-editor.dev/core': minor
---

The note editing bar names the open note by the number or symbol that the pages show, not by its internal id. Read that mark with `editor.getNoteDisplayMark()` or the `displayMark` field of `useNoteScopeState()`, which both follow a relayout that renumbers the open note; an endnote that moves whole to the next page reports its number there instead of `null`, and a footnote or endnote that moves whole is not reported as a continuation.
