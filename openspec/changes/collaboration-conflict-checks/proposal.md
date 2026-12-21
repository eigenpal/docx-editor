## Why

Two editors can lose the same edit and still agree after save and reopen. A third editor can also show different text when the first two reuse stale positions. An operation inventory alone cannot tell a contributor which combinations to check.

For example, one participant types in an empty paragraph while another removes its paragraph break. Both editors can agree on `Second` when the required result is `SecondX`. The same join can come from Backspace or rejection of an inserted paragraph mark.

## What Changes

- Give contributors one local command to find affected conflict rules, owners, examples, and gaps before editing.
- Check the expected result of each edit separately from agreement between participants.
- Replay small, deterministic sequences through real collaboration sessions and turn failures into focused tests.
- Start with paragraph joins. Check moves, splits, deletion, undo, reconnect, late participants, and saved documents.
- Compare retained paragraph breaks with the current room representation on the same edits. Keep this experiment outside production.
- Require evidence from released readers before treating a change to shared behavior as compatible.
- Group incompatible changes into the next planned room upgrade under the existing release policy.

## Capabilities

### New Capabilities

- `collaboration-conflict-checks` — discover affected rules and verify what happens to each edit.

### Modified Capabilities

None. This supplies evidence for the existing [conformance requirements](../full-document-yjs-collaboration/specs/collaboration-repair-and-conformance/spec.md). It does not declare any operation supported.

## Impact

The [paragraph boundary plan](../collaboration-paragraph-boundaries/proposal.md) covers the production work and the choice of storage.

Start with development tools and tests. Keep Yjs, the canonical tree, public APIs, room formats, and release gates unchanged. Any production change needs a separate review and compatibility decision. Try the [local discovery command](design.md#try-the-local-pilot). See the [design](design.md), [paragraph experiment and results](paragraph-boundaries.md), and [implementation tasks](tasks.md).
