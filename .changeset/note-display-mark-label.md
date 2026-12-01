---
'@docx-editor.dev/core': minor
---

The note editing bar names the open note by the number or symbol that the pages show, which `editor.getNoteDisplayMark()`, `snapshot().activeNote`, and `useNoteScopeState()` also report and follow across a relayout. A footnote or endnote that moves whole to the next page keeps its mark there and is not reported as a continuation.
