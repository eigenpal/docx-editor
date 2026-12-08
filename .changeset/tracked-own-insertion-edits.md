---
'@docx-editor.dev/core': patch
---

With TrackMineOnly, deleting or replacing your own pending inserted text through the editing API, such as a range that a tracked write returned, now revises that insertion as typing does: the words leave rather than being struck, and the new text joins your insertion. Your own deleted text, and the edges of your other pending changes, still refuse with `edit.tracked-own-pending-change`.
