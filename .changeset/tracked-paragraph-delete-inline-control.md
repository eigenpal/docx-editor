---
'@docx-editor.dev/core': patch
---

With `TrackMineOnly`, `Paragraph.delete()`, `Range.delete()`, and `Range.insertText(text, 'Replace')` across paragraphs now propose the removal of an inline content control that the deletion holds whole, so accept removes the control with its paragraph and reject restores it. A control that the deletion can't remove whole, such as a locked, empty, or too deeply nested control, still refuses with `NotSupported`. Fixes #2784
