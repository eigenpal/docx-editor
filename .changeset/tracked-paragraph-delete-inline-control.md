---
'@docx-editor.dev/core': patch
---

A tracked paragraph deletion now removes a paragraph that holds an inline content control when the deletion holds the control whole. With `TrackMineOnly`, `Paragraph.delete()` and `Range.delete()` propose the control's removal as one deletion: accept removes it with the paragraph, and reject restores it. A control that the deletion holds only in part, an empty control, and a control locked with `sdtLocked` or `sdtContentLocked` still refuse. Fixes #2784
