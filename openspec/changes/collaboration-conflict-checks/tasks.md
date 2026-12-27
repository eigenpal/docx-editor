## 0. Test the representation with plain text

- [x] 0.1 Compare the current editor, break deletion, and retained breaks on identical commands in both client orders.
- [x] 0.2 Test delivery variants, equal characters, a third writer, undo, redo, and encoded update size in the model.
- [x] 0.3 Record the undo mismatch after editing received text. Document the limits of the [experiment](paragraph-boundaries.md).
- [x] 0.4 Compare one return position with observed character identities. Include edits that the actor did not see.
- [x] 0.5 Check author undo and redo. Test later typing on both sides in the editor and model.
- [x] 0.6 Vary the first delivery before a split or another join. Stop on a wrong prerequisite.
- [ ] 0.7 Compare indexed reads, reviewer actions, formatting, selection, and long histories before proposing a production representation.

## 1. Discover the affected work

- [x] 1.1 Add a development catalog for paragraph joins. Link the mutation manifest, owners, readers, tests, and decisions.
- [x] 1.2 List affected owners, replay commands, and all pilot cases for unknown dependencies.
- [x] 1.3 Test renamed and deleted paths, untracked sources, missing tests, broken owners, and unrelated changes.
- [x] 1.4 Link the [pilot](design.md#try-the-local-pilot) from AGENTS.md. Separate regression tests from diagnostic comparisons.
- [x] 1.5 Promote the paragraph pilot to `check:collaboration`. Update AGENTS.md and the [collaboration guide](../../../docs/architecture/collaboration-compatibility.md#replay-a-collaboration-conflict).
- [ ] 1.6 Extend CC-03 owner checks beyond recognized paragraph dependencies. Report other unmapped paths separately until then.
  - [x] [Trace typing through a projected paragraph](design.md#trace-typing-through-a-projected-paragraph). Check visible positions, shared writes, text identity, and the reader. Report missing projection owners.

## 2. Establish independent expectations

- [x] 2.0 Run real editor controls for simultaneous joins, deliberate deletion, and typing after a move. Check reopened documents from all readers.
- [ ] 2.1 Run the design examples with two real editors and both client ID orders. Include Backspace and tracked rejection.
- [ ] 2.2 Verify local command results, deliberate deletion, insertion counts, paragraph order, selection, and remote cursors.
- [ ] 2.3 Compare live editors, a fresh room reader, canonical fingerprints, saved content, and reopened digests.
- [ ] 2.4 Exercise actor undo and redo, identical joins, changed metadata, lost neighbors, and a delayed third participant.
- [x] 2.5 Prove the checks detect shared loss, duplication, reversal, and a stale editor. Run the [reader tests](../../../scripts/collaboration/experiments/paragraph-breaks/readings.test.ts).

## 3. Make discovery repeatable

- [ ] 3.1 Add bounded seeded schedules. Vary actor identifiers independently of message order, duplication, and reconnect.
- [ ] 3.2 Reduce failures while preserving valid commands and dependencies. Test replay of the first differing checkpoint.
- [x] 3.3 Add the fixed editor cases to the regular test suite. Separate known failures, incomplete runs, and regressions.
- [ ] 3.4 Extend coverage to splits, moved cell text, and review decisions. Report coverage against the existing manifest.
  - [x] [Check a join from a change listener](paragraph-boundaries.md#check-a-join-from-a-change-listener). Compare the first synchronous read with both saved documents and the next edit.
  - [x] [Check peer typing during Undo recording](paragraph-boundaries.md#check-peer-typing-during-undo-recording). Preserve the peer's surviving letters after joins, Undo, and Redo.
  - [x] [Check a listener during a join repair](paragraph-boundaries.md#check-a-listener-during-a-join-repair). Check typing, a selected deletion, and a deliberate prefix deletion.
  - [x] [Check edits during attachment](paragraph-boundaries.md#check-edits-during-attachment). Refuse edits until the journal observer is active. Bound synchronous refreshes.
  - [x] [Check the last edit from a store listener](paragraph-boundaries.md#check-the-last-edit-from-a-store-listener). Reopen the file after a local split triggers a join and a text edit.
  - [x] [Check edits before a peer update appears](paragraph-boundaries.md#check-edits-before-a-peer-update-appears). Refuse a stale deletion or join. Check a fresh edit after delivery.
  - [ ] Keep the target and the writer's identity when another remote update arrives before a listener writes.
  - [ ] Edit the same paragraph after a join, split, or formatting change in one listener. Verify both writes and keep the work limits for repeated splits.
  - [x] [Check queued writes in an undo group](paragraph-boundaries.md#check-queued-writes-in-an-undo-group). Preserve explicit group boundaries and edits made after an interruption.
  - [x] [Join into a paragraph that Undo restores](paragraph-boundaries.md#join-into-a-paragraph-that-undo-restores). Check the next paragraph, its formatting, and an explicit deletion.
  - [ ] Check an empty original, typing before delivery, and the first author's Undo after the second join. Compare fresh and released readers.
  - [x] [Check an interrupted undo group](paragraph-boundaries.md#check-an-interrupted-undo-group). Protect joined text when delivery stops. Preserve the local draft if its write never starts.
  - [x] [Check a withdrawn word after a join](paragraph-boundaries.md#check-a-withdrawn-word-after-a-join). Keep a later edit in the restored paragraph when the author undoes the word first.
  - [ ] Check longer words, partial or explicit deletion, and withdrawal after the join's Undo. Keep the position when the original word returns.
  - [x] [Check a restored paragraph after combined updates](paragraph-boundaries.md#check-a-restored-paragraph-after-combined-updates). Compare live views, fresh reads, reopened files, and the next edit after Undo and Redo.
  - [ ] Check paragraph placement immediately after Carol undoes two joins in CC-66. Keep Bob's later history steps separate.
  - [x] [Check a restored text box or note](paragraph-boundaries.md#check-a-restored-text-box-or-note). Protect received typing and equation text. Allow a retry after the other participant undoes the edit.
  - [x] [Redo a replacement that removed a part](paragraph-boundaries.md#redo-a-replacement-that-removed-a-part). Keep typing in restored header, footer, and note parts. Skip unchanged parts when checking redo.
  - [x] [Repeat an edit to a shared note](paragraph-boundaries.md#repeat-an-edit-to-a-shared-note). Keep valid deletions, conversions, and replacements available after Undo.
  - [x] [Check moved cell text after a deletion](paragraph-boundaries.md#redo-a-cell-merge-after-a-deletion). Keep the deliberate deletion separate from the merge.
  - [x] [Check text in a previously blank source or destination before redo](paragraph-boundaries.md#redo-a-merge-that-omitted-a-blank-paragraph). Separate deliberate deletions from omissions.
  - [ ] Check typing that arrives after a merge omits a blank paragraph. Compare released readers before changing placement.
- [ ] 3.5 Connect the checks to released reader tests and format decisions. The [two-writer check](paragraph-boundaries.md#check-two-writers-after-undo) covers text order after undo. Verify placement after redo separately. Keep release approval separate.
- [ ] 3.6 Review each changed checkpoint against its PB requirement before promoting the staged repair to `main`.
- [x] 3.7 Check the merge base in local and CI runs. Reject deleted cases, changed expectations for known failures, and new exceptions for passing cases.
- [x] 3.8 [Trace one replay](design.md#run-the-paragraph-checks) through each live and reopened view. Preserve the first unverified read and the strict result. Check formatting separately from text.
- [x] 3.9 Require a complete record of each mixed writer assignment and delivery order after undo. Keep candidate-only checks separate.

## Production work

Track representation, integration, and migration in the [paragraph boundary plan](../collaboration-paragraph-boundaries/tasks.md). Those tasks do not block the development checks.
