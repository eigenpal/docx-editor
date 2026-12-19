## 0. Test the representation with plain text

- [x] 0.1 Compare the current editor, break deletion, and retained breaks on identical commands in both client orders.
- [x] 0.2 Test delivery variants, equal characters, a third writer, undo, redo, and encoded update size in the model.
- [x] 0.3 Record the undo mismatch after editing received text. Document the limits of the [experiment](paragraph-boundaries.md).
- [x] 0.4 Compare one return position with observed character identities. Include edits that the actor did not see.
- [x] 0.5 Check author undo and redo, independent edits, and subsequent typing on both sides in the editor and model.
- [x] 0.6 Vary the first delivery before a split or another join. Stop on a wrong prerequisite.
- [ ] 0.7 Compare indexed reads, reviewer actions, formatting, selection, and long histories before proposing a production representation.

## 1. Discover the affected work

- [x] 1.1 Add a development catalog for paragraph joins. Link the mutation manifest, owners, readers, tests, and decisions.
- [x] 1.2 List affected owners, replay commands, and all pilot cases for unknown dependencies.
- [x] 1.3 Test renamed and deleted paths, untracked sources, missing tests, broken owners, and unrelated changes.
- [ ] 1.4 Promote the [pilot](design.md#try-the-local-pilot) to the general command. Document it in AGENTS.md and the collaboration guide.

## 2. Establish independent expectations

- [ ] 2.1 Run the design examples with two real editors and both client ID orders. Include Backspace and tracked rejection.
- [ ] 2.2 Verify local command results, deliberate deletion, insertion counts, paragraph order, selection, and remote cursors.
- [ ] 2.3 Compare live editors, a fresh room reader, canonical fingerprints, saved content, and reopened digests.
- [ ] 2.4 Exercise actor undo and redo, identical joins, changed metadata, lost neighbors, and a delayed third participant.
- [ ] 2.5 Prove the checks detect shared loss, duplication, reversal, and a stale editor. Keep the failing examples reproducible.

## 3. Make discovery repeatable

- [ ] 3.1 Add bounded seeded schedules. Vary actor identifiers independently of message order, duplication, and reconnect.
- [ ] 3.2 Reduce failures while preserving valid commands and dependencies. Test replay of the first differing checkpoint.
- [ ] 3.3 Add a small regression check to CI. Separate known gaps, incomplete runs, and new failures.
- [ ] 3.4 Extend coverage to splits, moved cell text, and review decisions. Report coverage against the existing manifest.

## 4. Evaluate the production design separately

These tasks require a separate production proposal. They do not block the development checks.

- [ ] 4.1 Try a compatible writer first. Compare released and candidate readers on the same updates and saved rooms.
- [ ] 4.2 If necessary, compare explicit boundary representations using the same cases and resource limits.
- [ ] 4.3 Document ownership, retention, and invalidation. Check malformed records, cycles, sequence limits, cold reads, history size, and input latency.
- [ ] 4.4 Record the compatibility decision for each production change. Route incompatible changes to the next format batch.
- [ ] 4.5 Verify refusal, backup, migration, reopen, editing, and rollback for the combined batch before promotion.
