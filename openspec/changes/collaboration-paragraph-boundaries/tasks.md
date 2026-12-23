# Implementation plan

This checklist tracks production work. Checked items record evidence only. The [conflict checks](../collaboration-conflict-checks/tasks.md) own the shared test tools. Keep the [requirements](specs/collaboration-paragraph-boundaries/spec.md) independent of any proposed storage format.

## 1. Reproduce the remaining failure

- [x] 1.1 Record the [two populated examples](../collaboration-conflict-checks/paragraph-boundaries.md#test-populated-paragraphs-separately) on main and the empty-paragraph repair.
- [x] 1.2 Record the [undo difference](../collaboration-conflict-checks/paragraph-boundaries.md#a-retained-break-alone-changes-undo) of the plain retained-break model and the staged repair.
- [ ] 1.3 Add the populated examples to the production peer tests with the fix. Include undo, redo, and further typing.
- [ ] 1.4 Trace the original positions of 0, 9, X, and ! through capture, writes, reads, and export.
- [ ] 1.5 Freeze the expected result at each step. Prove the tests reject shared loss, duplication, reversal, and a stale reader.

Run from the repository root with the pinned Bun version.

```sh
bun ./scripts/collaboration/experiments/paragraph-breaks/affected.mjs --path packages/pro/src/collaboration/document/paragraph-text-follow.ts
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --baseline
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --populated --verify-editor
```

The baseline checks for changes to [recorded failures](../../../scripts/collaboration/experiments/paragraph-breaks/known-failures.jsonl). Strict verification fails for Bob's lower client ID on main and the staged repair. It must pass all four schedules on the replacement. Keep each schedule. Once it passes, remove only its `failure` field. Add the positive peer test in the same commit. Never set the required result to the observed failure.

## 2. Establish the placement contract

- [ ] 2.0 Verify the [undo rule](design.md#before-promotion) before promotion. Require the original right span to return with its edits.
- [ ] 2.1 Give each captured action an explicit intent. Cover joins, splits, text deletion, cell replacement, moves, and review decisions.
- [ ] 2.2 Capture ordered boundaries for multi-break edits before mutation. Verify atomic refusal when any step fails.
- [ ] 2.3 Define stable position, side, and identity across empty paragraphs, moved text, deleted neighbors, and author redo.
- [ ] 2.4 Verify the [undo rule](design.md#which-edits-keep-text-after-undo) across multiple sources, explicit moves, and independent author history.
- [ ] 2.5 Verify paragraph identities, properties, and revision effects independently of text placement. Include PB-05 with different alignments and section marks.

## 3. Decide the representation

- [ ] 3.1 Test whether a writer alone can order X after 9. Run the [writer combinations](design.md#first-compatibility-trial) against released readers.
- [ ] 3.2 If it fails, save the first distinguishing example. Determine whether a reader change alone can solve it.
- [ ] 3.3 Test the alternative sequence in isolated rooms with stable logical positions, rich runs, embedded nodes, and indexed reads.
- [ ] 3.4 Compare behavior, work, retained state, and recovery on the same fixtures. Record rejected alternatives and unresolved cases.
- [ ] 3.5 Select the least disruptive passing design. If neither passes, stop before production changes.
- [ ] 3.6 If storage changes, revise the one-text-per-paragraph contract and relevant replication requirements before implementation.

## 4. Integrate and prevent regressions

- [ ] 4.1 Route live edits, fresh reads, history, presence, and saved content through one placement implementation.
- [ ] 4.2 Validate cold indexing, metadata-only changes, former owners, and new owners against independent full reads.
- [ ] 4.3 Test empty, populated, repeated, and mixed content. Use the [equal text check](../collaboration-conflict-checks/paragraph-boundaries.md#check-which-author-owns-an-identical-letter) for PB-04. Include empty runs, bookmarks, drawings, wrappers, and non-BMP text.
- [ ] 4.4 Exercise Backspace, forward deletion, Enter, range replacement, formatting, suggestions, single decisions, and bulk decisions.
- [ ] 4.5 Exercise body, headers, footers, notes, tables, and cells. Test moves and intentional removal at each container edge.
- [ ] 4.6 Vary participant IDs and deliveries independently. Include duplicate updates, reconnect, late join, and each author's undo in PB-03, PB-05, and PB-06.
- [ ] 4.7 Check both caret directions, remote selections, further editing, canonical fingerprints, saved rooms, and reopened DOCX.
- [ ] 4.8 Register each affected owner and regression in the discovery command. Run the required cases locally and in CI.
- [ ] 4.9 Block new failures, missing cases, and incomplete runs. Convert each reduced failure into a permanent test.
- [ ] 4.10 Fix the existing PB-26 bold loss on undo with original or previously received text. Check the mark after redo and reopen.
- [ ] 4.11 Extend PB-29 to clearing BC in `[A][BC]` with unseen x before, inside, and after BC. Check undo of both the join and the deletion. Also let two authors delete the same character. Check both undo orders.
  - Clear A in `[A][D]`. Let a peer join D into the empty paragraph. Undo the deletion and expect `[AD]`.
  - First join AB and xy in `[AB][xy][D]`. Clear ABxy and repeat. Expect `[ABxyD]`.
  - Check removal of the entire empty paragraph separately. Restoring its text must leave `[D]` until the peer restores that paragraph.

## 5. Bound cost and failure

- [ ] 5.1 Measure 32, 64, and 128 successive joins and reversals. Verify that unrelated edits avoid the join history.
- [ ] 5.2 Measure cold load, repeated undo, and bytes. Vary each side across 1, 1,000, and 100,000 characters.
- [ ] 5.3 Run the [existing budgets](../full-document-yjs-collaboration/collaboration-budgets.md) and browser input checks on maintained hardware.
- [ ] 5.4 Test malformed values, missing dependencies, cycles, duplicate identities, bounded retries, and resource exhaustion.
- [ ] 5.5 Prove that compaction retains referenced content or changes generations safely. Recover unsent edits without duplicate writes.

## 6. Release only after verification

- [ ] 6.1 Record the compatibility decision for each production change. Run the release catalog with both writer directions.
- [ ] 6.2 For incompatible changes, document affected fields, migration, and recovery. Use the next format batch and a minor release or higher.
- [ ] 6.3 Test old-client refusal before mutation, backup, interruption, migration, reopen, further edits, and rollback without overwriting later edits.
- [ ] 6.4 Confirm no unintended changes to public APIs, supported commands, or DOCX fidelity. Keep the existing format until all checks pass.
- [ ] 6.5 Remove superseded placement paths and unused caches. Retain the reader and fixtures needed for recovery.

Completion requires evidence for each applicable task. Record why a conditional task does not apply. Passing the plain text experiment or merging the empty-paragraph repair does not complete this plan.
