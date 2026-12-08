---
'@docx-editor.dev/core': patch
---

Inserting a picture while text is selected now replaces the selection, as typed text does, instead of failing as a stale insert target. In suggesting mode the selected text is proposed for deletion and the picture is proposed after it. A selection that reaches placeholder text in a content control is refused with a clear reason.
