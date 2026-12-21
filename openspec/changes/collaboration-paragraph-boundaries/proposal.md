# Preserve text across paragraph joins and splits

## Why

Removing a paragraph break can change a number, even when every editor and every saved file agree. Start with `[A0][X]`. Alice appends `9` and `!` to the respective paragraphs while Bob joins them. One client order gives `[A0X!9]`. The required result is `[A09X!]`.

[PR #2958](https://github.com/eigenpal/docx-editor/pull/2958) merged into `collaboration-format-next` for joins involving an empty paragraph. Both populated examples still fail with Bob's lower client ID on main and the staged repair. The [experiment](../collaboration-conflict-checks/paragraph-boundaries.md#test-populated-paragraphs-separately) reproduces the error with original and recently received text.

Today a join can copy text into another shared paragraph. Later operations must reconstruct which copy owns each character and where delayed typing belongs. The editor needs one durable answer, even after the neighboring characters disappear.

## What Changes

- Give each paragraph break an identity independent of its text, current owner, and visible offset.
- Give joins, splits, and undo one rule for ordering text. Keep paragraph properties specific to each command.
- Restore each original side with its edits and formatting when another participant restores a break.
- Use the same placement result for editing, remote selections, history, new participants, and export.
- Test existing room fields first. Compare them with an ordered sequence that retains hidden breaks.
- Require expected content, bounded work, and recovery tests before choosing a storage format.

## Capabilities

### New Capabilities

- `collaboration-paragraph-boundaries` — preserve text identity and order through structural edits and delayed delivery.

### Modified Capabilities

None in this planning change. The [one-text-per-paragraph contract](../paragraph-text-collaboration/specs/paragraph-text-collaboration/spec.md) remains in force. A different storage format requires an explicit revision of that contract before implementation.

## Impact

**Proposed work only.** This plan changes no room, release, editor API, or DOCX file. Keep Yjs, the canonical tree, and the existing public APIs. The [conflict checks](../collaboration-conflict-checks/proposal.md) provide the tests and change discovery. This proposal owns the production rules and the decision about storage.

Start with the [populated paragraph failure](tasks.md#1-reproduce-the-remaining-failure). Use the [design](design.md) to compare implementations. Resolve the [undo decision](design.md#before-promotion) before promoting the staged batch to `main`. A further room migration requires evidence that compatible writes cannot meet the contract.
