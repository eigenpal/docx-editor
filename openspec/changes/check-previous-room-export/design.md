## What the state proves

When a participant joins paragraphs, several records can represent one letter. Undo and Redo can leave more than one copy in a paragraph. A reader can hide every copy. The export can then omit a letter even when its digest matches the stored state.

The server first checks the digest. A caller of `migrateCollaborationRoom` must do the same. Yjs can store changes it cannot apply yet. Reject both pending structures and pending deletions before reading an earlier document.

## Compare the same records

Only the step from `1.6.6.2` to `1.6.7.2` uses this check. The two formats store the same fields. Their paragraph repairs can disagree. Check both versions on a disposable document. Rebuild the indexes and apply the usual limits and export checks. Keep the normal version check on every live read and join.

Compare the documents with the migration checks for paragraph order, text, formatting, structure, media, and links. Identical archives need only one parse for both checks. If bytes differ, compare the contents before deciding. Different compression can preserve the same document. This adds one document read during an upgrade. It adds no shared records or work to typing.

## Refuse and recover

A disagreement stops migration before seeding, backup, or replacement. Keep the original state and export. Report the error code without the text. Never use the comparison document as an automatic repair.

Both readers can still agree on an omission. Keep the real peer tests for accepted edits, deliberate deletions, and undo history. Before promotion, run the reader repair and the migration check together against the previous release.
