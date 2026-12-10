---
'@docx-editor.dev/core': patch
---

Typing with the caret inside a content control that a tracked deletion removes now puts the text beside the deletion, as it does beside other deleted text. A write that targets such a control, such as `ContentControl.insertText` or `setValue`, is refused with `NotImplemented`.
