---
'@docx-editor.dev/core': patch
---

With TrackMineOnly, deleting or replacing your own pending inserted text in one paragraph through the editing API, such as a range that a tracked write returned, now revises that insertion as typing does: the words leave rather than being struck, and the new text joins your insertion. Typing over your own pending insertion that holds an equation also places the new text where the insertion was.
