## Decision

Keep Yjs for update delivery and shared identity. Keep the tree store as the source of document content. Give each conflict rule one owner that decides which content belongs where. Centralize discovery and checks in development tools, as the [read catalog](../incremental-document-reads/design.md) does. Do not add a runtime dispatcher or another copy of the document.

## Evaluate a different text representation

The [paragraph experiment](paragraph-boundaries.md) compares the editor with two models that keep text in one ordered sequence. Hiding a break by contributor preserves the original positions of text, even between two empty paragraphs. One undo cannot cancel someone else's join. The [undo comparison](paragraph-boundaries.md#which-edits-affect-ownership) shows how the staged repair differs from restoring the original sides.

Use the same [cases](../../../scripts/collaboration/experiments/paragraph-breaks/cases.ts) and independent expectations for all readers. Group them by conflict family before interpreting their counts. The experiment covers plain text and one direct bold mark. The local pilot covers one conflict rule. Production readiness checks remain separate work.

## Why the existing checks miss cases

The [mutation manifest](../full-document-yjs-collaboration/authorable-mutation-manifest.json) lists operations and story scopes. The [conformance plan](../full-document-yjs-collaboration/tasks.md) calls for schedules with two and three participants in tasks 10.1 and 10.2. The [peer harness](../../../packages/pro/src/collaboration/__tests__/document-peer-support.ts) compares package fingerprints and save/reopen digests. Individual tests also assert expected text. The missing link connects a changed implementation to all applicable expectations.

For example, a join moves characters from one paragraph into another. Concurrent typing can follow a moved character. An empty paragraph has no character to follow. A correct delivery of every update can therefore leave accepted text invisible. A test that only compares the peers cannot distinguish this result from success.

A second failure has a different cause. An open editor can miss a change to placement metadata. A late participant reads the same room from scratch and sees different text. A test needs both a fresh reader and an independent expected result.

## Trace the action that caused the change

Use these performance checks as examples. Each link identifies the revision that informed the design. The pilot runs independently.

| Performance check | Required collaboration evidence |
| --- | --- |
| [Indirect callers](https://github.com/eigenpal/docx-editor/pull/2971/commits/6b2cf9eded375393b18fd843597575df53b3e09d) and [actual execution](https://github.com/eigenpal/docx-editor/pull/2974/commits/52c8e8e0e865580ce8a98bd980022518477b4751) | Identify the initiating command and actor. Verify the store operation and the shared write separately. |
| [Missing measurements](https://github.com/eigenpal/docx-editor/pull/2963/commits/1521c7b5c876216a1dbb5d386be90d5da885198d) | Fix the reader list and checkpoints before execution. Distinguish an incomplete observation from a successful read of an empty paragraph. |
| [The next input](https://github.com/eigenpal/docx-editor/pull/2938/commits/06bc76037c731b39a2b7d2be9e75f7eb0f05c1f0) | After undo and redo, type on both sides. A matching screenshot cannot prove the next edit reaches the correct paragraph. |
| [Grouped results](https://github.com/eigenpal/docx-editor/pull/2996/commits/4e80403a4739a4d7fcd9bc05b6f44cc876b24fcc) | Report the first difference by requirement, actor order, delivery, reader, and checkpoint. Keep the underlying result and a replay command. |

The pilot maps each fixed command sequence to its primary PB requirement. Use `affected.mjs --json` to find the cases under `rule.coverage`. A case can also check another rule. For example, PB-23 uses the PB-01 cases for compatibility. Keep the issue reference on a recorded failure separate from the rule that defines the expected result.

## Find the affected rules

Add a typed development catalog under `scripts/collaboration/`. Reference the existing manifest and tests by stable keys. A row identifies the rule, operation kinds, entry points, applicable stories, owner, shared inputs, and affected readers. It also names expected outcomes, schedules, regression tests, and compatibility evidence. Reference existing decision records where they apply. Keep the release decision in one place.

### Try the local pilot

The [catalog](../../../scripts/collaboration/experiments/paragraph-breaks/impact.ts) covers one rule for plain body paragraphs. The [command](../../../scripts/collaboration/experiments/paragraph-breaks/affected.mjs) lists the affected operations, owners, regression tests, compatibility decisions, and replay commands. It reads the working copy. It makes no edits and runs no tests.

```sh
bun ./scripts/collaboration/experiments/paragraph-breaks/affected.mjs --changed origin/main
bun ./scripts/collaboration/experiments/paragraph-breaks/affected.mjs --path packages/core/src/editor/cell-rectangle-clear.ts
bun ./scripts/collaboration/experiments/paragraph-breaks/affected.mjs --json
```

With no path filter, you get the entire pilot. An unowned join dependency selects all pilot cases and fails the command. An unmapped path outside that family selects every pilot case and reports a warning. The command also fails on missing owners, linked files, operations, or examples. It lists unsupported operation kinds separately from operations outside this pilot. A listed operation does not guarantee coverage of every variant or story. Keep the existing tests for review decisions and cells.

The [scenario map](../../../scripts/collaboration/experiments/paragraph-breaks/coverage.ts) links each CC and PB requirement to checks or an open task. The JSON report includes case names, linked tests, and task numbers. A pilot entry has a check. A partial entry needs more work. A planned entry has no direct check. These labels describe coverage. They do not say that the editor passes.

1. Run the regression tests under `commands` in the JSON report. All must pass. The regular test suite includes [real editor controls](../../../scripts/collaboration/experiments/paragraph-breaks/editor.test.ts) and model tests.
2. Use `bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --baseline` for the same editor checks as `baseline.test.ts`. Check the reported matches and known failures separately.
3. Use the separate `diagnostics` to isolate a failure. Add `--json` to inspect every difference. Strict verification rejects even known failures.
4. Stop on a changed failure, missing case, or incomplete run. Add a focused regression before changing placement. The selector and diagnostic comparisons have no separate release hook.

Run `bun test ./scripts/collaboration/experiments/paragraph-breaks/inside-undo.test.ts` for PB-01 after the first delivery. A placement error can hide a second error when another participant edits the joined paragraph. The test checks both original sides independently. It uses the unique X to place an edit, even when earlier text appears out of order. It also checks typing at the start. Both editors, a fresh reader, and their reopened documents must agree after each step. Check the first recipient before the reply and compare its view after duplicate delivery. The baseline still checks the initial order. When that order is wrong, this test permits redo to preserve it or restore the specified order. A passing result alone does not prove the specified order.

### Find the first different paragraph

Run `bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --baseline --json`. Keep the full report. Each row under `observations` gives the primary requirement, actor IDs, delivery, verified read count, and status. A match covers one schedule. PB-29 still needs the cases in [task 4.11](../collaboration-paragraph-boundaries/tasks.md). For a shared placement error, `first` gives the first reader in check order and the expected and actual paragraphs.

For an incomplete run, check `error` and `reads`. If a required view remains unchecked, `nextRead` identifies the first one. A DOCX counts only after its content and fingerprint pass. A disagreement names both views. For example, `undone/Alice/live` and `undone/Bob/DOCX` can disagree. Either view can be stale. Compare both with the independent expectation before assigning the error.

An invalid plan stops before the first read. A missing expectation can fail the run after every required read passes. In both cases, the report omits `nextRead` and verification fails. A failed prerequisite cancels dependent edits and their reads.

The reader tests also check the plan for edits after a failed join. A plan alone cannot verify these edits. Replay the history on the repaired editor and check each later view.

Copy one exact `id` to run a single schedule. Quote it as one argument.

```sh
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --replay 'offline/observed deletion, A=1, B=2' --json
```

Check `verified` for every live reader and each reopened DOCX. After one-way delivery, check the recipient and a fresh copy of the recipient’s room. Reopen both exports before the next edit. The sender can still have a different state. Shared checkpoints check all participants who received the updates and a separate fresh participant. Each fresh participant and each reopened package must have a new identity.

A strict replay fails on any status except `matched`, including a known or resolved failure. Review resolved failures before editing the baseline.

### Run the paragraph checks

Use the [contributor guide](../../../docs/architecture/collaboration-compatibility.md#replay-a-collaboration-conflict) to select and replay fixed editor schedules. The [experiment commands](paragraph-boundaries.md#repeat-the-experiment) remain available for diagnostics.

```sh
bun run check:collaboration --list --changed origin/main
bun run check:collaboration --rule paragraph-join --triage --json
bun run check:collaboration --replay PB-01
bun run check:collaboration --replay 'offline/observed deletion, A=1, B=2'
bun run check:collaboration --replay 'populated/populated/received, A=2, B=1' --trace --json
```

For one exact ID, `--trace` records the paragraph text and any direct bold checks during the replay. Compare each sample with the independent expectation for that checkpoint. Capture each view before comparing readers. Count it as verified only after the comparison succeeds. If a read fails, keep the samples and the first unchecked position. Do not run a second edit, save, or reopen to reconstruct the trace.

Reuse [changedPaths and relevant](../../../scripts/collaboration/policy.mjs) for implementation files, including core editing paths. Include both sides of renames, staged, unstaged, and untracked changes. In CI, use the pull request base and head. Include catalog, rule, fixture, manifest, and test changes explicitly. A test import graph alone misses these dependencies. Use the [coverage contract](../../../packages/core/src/store/store/collaboration-coverage-contract.ts) for unsupported operations and variants. Check new manifest entries for a rule or an explicit coverage gap. A replay fixture alone proves no conflict outcome. Report the changed path and reason for each selection. Follow dependencies from shared inputs to all readers. Select all rules for common infrastructure or uncertain dependencies. Report an unmatched collaboration path as a gap, even if the full run passes. Distinguish a known gap, an unsupported operation, and an unrelated change. Keep `collaboration:check` responsible for release policy and `collaboration:test` responsible for testing released packages.

### Trace typing through a projected paragraph

A visible text offset can point into a different shared paragraph after a join or split. Trace the edit before checking Undo.

```sh
bun run check:collaboration --list --path packages/pro/src/collaboration/document/projected-journal.ts
```

1. Check which text and offset the writer receives. Run the projected journal tests for split text and reordered inserts.
2. Compare direct typing with the full journal. Check each effect against the changes that precede it.
3. Check the original character identities when a peer copies or restores text. Equal letters can hide a wrong target.
4. Compare the visible text with a fresh session and a reopened file after Undo and Redo.

The report lists the tests for each step. A new `projected-*` or `journal-projection*` file in the collaboration document directory needs an owner. Other unmapped files still need separate review.

### First rule and owners

Use the paragraph break as the unit of intent. Map `joinParagraphs` and `rejectRevision` to the same join outcome where applicable. Include `insertText`, `deleteText`, and `splitParagraph` as interacting operations. Test command paths separately. A direct journal test cannot prove that a command captured the join.

| Responsibility | Starting point | Question for the contributor |
| --- | --- | --- |
| Capture | [Store](../../../packages/core/src/store/store/tree-store.ts) and [revision resolution](../../../packages/core/src/store/store/revision-paragraph-merge.ts) | Which paragraph survives, and which text did the actor actually delete? |
| Shared writes | [Journal](../../../packages/pro/src/collaboration/document/journal.ts) | Can a reader distinguish a join from deletion after offline delivery? |
| Placement | [Text placement](../../../packages/pro/src/collaboration/document/paragraph-text-follow.ts) | Where does each surviving insertion appear, and in what order? |
| Invalidation | [Registry](../../../packages/pro/src/collaboration/document/registry.ts) and [dirty paths](../../../packages/pro/src/collaboration/document/registry-dirty-paths.ts) | Which sources and destinations change when only one field changes? |
| History | [Undo guard](../../../packages/pro/src/collaboration/document/tombstone-guard.ts) | Does undo remove only the local contribution? |
| Compatibility | [Release scenarios](../../../scripts/collaboration/scenarios.mjs) | Do released participants interpret the same updates identically? |

Distinguish removing a break from clearing a cell. The editor can implement both with a paragraph merge. Only the first command intends to keep unseen text in the removed paragraph. Share text placement across genuine joins. Check paragraph identity and formatting against the specific command. Backspace and tracked rejection can transfer different properties.

Keep capture explicit. Pass the removed paragraph, survivor, and boundary through the existing transaction and journal. Do not infer a join from missing content. Do not rely on the identity of an unrelated array. Use one placement function for a live update and a fresh read. Make its dependencies explicit so a metadata change invalidates both former and current destinations. Test its result against examples that never call this function.

A break remains relevant before the first update from the right and after adoption copies the visible text. Use stable logical identities across undo and redo. Keep each continuation with its source. Use the same rule whether the join writer saw the text or received it later.

### Smallest useful experiment

First test a writer that uses only existing identities and fields. If the room lacks enough information, prototype a stable boundary for a joined paragraph. The boundary needs a position even when both paragraphs start empty. It must preserve the order of successive joins when the survivor moves or splits. A sequence number local to one destination loses that order. A fallback to the current paragraph end puts earlier text after later additions.

Compare representations on the same fixtures before choosing one. Include removal of the neighboring character, chains of empty paragraphs, repeated text, and undo of identical joins. Reject cycles, unsafe values, and unbounded traversal. Check that the writer only emits values its reader accepts. Measure affected paragraphs, visited characters, encoded update size, and retained history using the [existing budgets](../full-document-yjs-collaboration/collaboration-budgets.md). Check the 200 ms input target separately on the editor surface. Do not scan a whole room to locate a boundary on each key.

## Check the result independently

Use short synthetic paragraphs. Each row gives the ordered paragraphs before and after the edit. A pair of brackets denotes one paragraph. Empty brackets denote an empty paragraph. The expected results below are test requirements for the experiment. They do not describe released support.

| Initial paragraphs | Concurrent or delayed actions | Required paragraphs after synchronization |
| --- | --- | --- |
| `[Second][][Third]` | Alice types X in the empty paragraph. Bob removes the preceding break. | `[SecondX][Third]` |
| `[Second][][Third]` | Bob rejects the inserted break while Alice types X after it. | `[SecondX][Third]` |
| `[A][][D]` | Alice types 1 on the right, then 0 after A. Bob joins and formats the first received digit. | `[A1][D]` at first delivery, then `[A01][D]` |
| `[A][][D]` | Alice types 12 on the left and x on the right. Bob joins, receives only 12, and splits between the digits. | `[A1][2x][D]` |
| `[A][][D]` | Alice types 12 on the right and x on the left. Bob joins, sees 12, inserts ! after A, and splits between the digits. | `[A!x1][2][D]` or `[Ax!1][2][D]` according to the original client IDs |
| `[A][][][D]` | Alice types 12 after A, y in the third paragraph, then x in the second. Bob joins twice, receives only 12 and y, and splits between the digits. | `[A1][2xy][D]` |
| `[A][][D]` | Bob joins, sees A12xy, and splits between x and y. Alice continues 2 with 3. | `[A123x][y][D]` |
| `[A][][][]` | Alice types 1 after A and 2 in the third paragraph. Bob joins twice, sees A12, and removes the last break. | `[A12]` |
| `[A][]` | Alice types XY, then edits the joined text to X!Y. Carol types Z offline. Bob undoes the join after Alice restores !. | `[A][X!YZ]` or `[A][ZX!Y]` in the original concurrent order |
| `[A][B]` | Alice types X after B. Bob joins B into A. | `[ABX]` |
| `[A0][X][D]` | Alice appends 9 to the first paragraph and ! to the second. Bob removes the first break. | `[A09X!][D]` |
| `[A][][][D]` | Alice types X in the second empty paragraph offline. Bob joins it into the first, then appends D. | `[A][XD]` |
| `[P][A][][][D]` | Carol types X and Y in the empty paragraphs offline. Alice joins the first empty paragraph into A. Bob joins A into P. Then he appends the remaining empty paragraph. | `[PAXY][D]` |
| `[P][A][][][D]` | Carol types X and Y in the empty paragraphs offline. Bob joins the two empty paragraphs first, then joins their result into A. | `[P][AXY][D]` |
| `[P][AB][][C]` | Alice types X in the empty paragraph offline. Bob joins it into AB, deletes B, then joins A into P. | `[PAX][C]` |
| `[A][X]` | Bob sees X, explicitly deletes X, and joins the paragraphs. | `[A]` |

For each case, verify successful command results and the local state before delivery. Track synthetic insertions by actor and action, including equal characters from different actions. Require exactly one visible occurrence per surviving insertion, its correct destination, and the specified order. Distinguish deliberate deletion from unseen typing. Never require all conflicting edits to survive indiscriminately. For truly concurrent ties, list permitted outcomes and require one stable result across delivery orders for fixed identities.

Extend the [independent join model](../../../packages/pro/src/collaboration/__tests__/document-undo-rejoin-cycle-fuzz.test.ts). Generate the commands once per seed. Replay the same commands with both client ID orders or all six three-writer orders. Keep message dependencies, delivery order, journal flushes, and undo group boundaries explicit. A sender can issue an action only after it observes the prerequisites for that action. Vary delivery separately, including updates that Yjs holds until a prerequisite arrives. Check equal characters by identity in the live room. Use distinct surrounding text and counts after DOCX export removes identities. If two assignments remain indistinguishable after export, report that limit and check authorship before export. Use the peer harness with detached peers for delayed, reversed, duplicate, and merged updates. Include an offline third writer, a late reader, and a participant who reconnects. Exercise undo and redo by each actor at defined points. Check the unaffected actor's content after each step. For identical joins, one undo must leave the other join in effect. Check cursor and selection destinations when the visible paragraph changes.

At each settled step compare editor content, canonical fingerprints, a fresh room reader, and saved and reopened DOCX content. Compare the reopened result to the expectation too. A saved room and a DOCX have different histories. Keep package relationships, unknown content, formatting, and review markers in the relevant fixtures. Record the first differing step and reader. Classify command refusal, lost or duplicated content, wrong position, divergence, and save failure separately.

## Local and CI results

Use the same case IDs, limits, and pass criteria locally and in CI. The [baseline](../../../scripts/collaboration/experiments/paragraph-breaks/known-failures.jsonl) records one line per editor schedule. The ID names the case and participant IDs. A failure records the checkpoint, readers, type, expectation, actual result, and issue or tracked PB scenario. The runner compares all recorded checkpoints. An incorrect prerequisite stops later commands. This preserves the first difference without fabricating later results.

Only an exact failure match counts as known. A new or changed failure, a missing or duplicate schedule, or an incomplete run fails the check. Reader disagreement and export errors always fail it. A resolved failure reports a stale entry. Remove its `failure` and any associated `review`. Review the positive test and the correction together. Never regenerate the baseline from a candidate or use it to derive expectations.

Add a schedule with its ID first. Pair failures record the full expected sequence. For each three-author schedule, use the PB scenarios to record its `history` before reading editor output. Each entry gives the checkpoint, expected paragraphs, and any bold text, in order. Include steps after the first known failure. The runner compares each reached expectation with that record. A passing history must reach the entire sequence. Cleanup preserves the ID and the full history.

Use `bun run check:collaboration --changed origin/main` with the actual target branch. CI uses the first parent of the pull request merge or the previous push. Dependabot checks its branch against the pull request base. The command selects paths and reads the records at the merge base. It never runs earlier code. When a format branch predates the pilot, include the reviewed records from `main`. The check uses only shared `main` history. It rejects missing history or a deleted baseline. A list or a strict replay does not compare revisions.

Keep every existing ID, even when you remove an exception. A passing pair records only its ID. Review its expected text in the fixture. A failing pair records every expected step. A history records every expected step and bold mark. The comparison checks those expectations even when the submitted record drops the failure. Review new cases on the unchanged editor first.

Dependency changes select all schedules. For missing owners, compare `selection.gaps` with `selection.newGaps`. An existing or removed file still selects every schedule and reports partial coverage. A new paragraph dependency without an owner fails the comparison. When renaming a file, update its catalog path. A missing referenced file always fails.

### Review a changed failure

Run `bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --baseline --json` on both revisions with the same cases. A change to a later checkpoint can expose another failure. It cannot count as a fix for the whole case.

1. For a resolved case, remove `failure` and any associated `review`. The optional `--baseline --prune-resolved` command removes only those fields after a complete run. It compares the expectation with the recorded text and formatting first. A changed expectation fails the check and keeps the entry. A missing checkpoint makes the run incomplete. The command still exits unsuccessfully when it finds stale entries. Review the diff and rerun `--baseline`.
2. For a changed failure, prefer fixing the remaining defect. Keep the independent expectation. Record the previous checkpoint and the new expected and actual states in the PR.
3. If an earlier failure prevented this checkpoint, link the exact PB scenario and show both replays. An independent reviewer must approve the replacement exception in the same PR before merging. Change only that record. Run `--changed` to get the digest of the schedule ID and both failures. Add `review` next to `failure` with that digest in `change` and an explanation in `reason`. The check requires a later checkpoint, the PB link, and the exact result. The command lists all needed digests together. Each digest identifies one change. Code review verifies the approval. When integrating several changes from `main`, retain the exact reviewed records in the shared history. Correcting a valid issue link alone does not change a result.
4. For a failure already present on the unchanged engine, require its reproduction and a reviewed issue or PB reference. Never exempt a regression in a passing case, reader disagreement, a refused command, or an incomplete run.
5. Reject stale entries and all unreviewed changes. Keep the format decision separate. A test exception cannot authorize a different interpretation of an existing room.

For the [staged repair](../collaboration-paragraph-boundaries/design.md#before-promotion), 173 failures resolved and 60 cases reached a different failure. The other 22 failures stayed the same. The changed cases cover PB-07, PB-08, and PB-10 through PB-12. The proposed undo rule and the staged rule differ. Resolve those cases before promoting the batch to `main`. Keep the candidate's existing compatibility decision and its migration tests under review.

## Delivery and release

1. Start with fixed examples and both client ID orders. Show uncovered combinations and known failures in a local report.
2. Add bounded sequence generation around affected rules. Preserve prerequisites while reducing a failing sequence.
3. Save a synthetic replay with a stable case ID, actor IDs, commands, delivery order, and expected checkpoints.
4. Check in each reduced failure as a focused regression. Block new regressions in covered cases. Keep existing failures visible.
5. Expand to split, table removal, and tracked review paths. Run the broader seeded tests before a format promotion.

### Conditional production follow-up

A separate design decision must select a representation and define its owner, retention, invalidation, and malformed-input behavior. The experiment does not authorize implementation, migration, or promotion. Use the [compatibility policy](../../../docs/architecture/collaboration-compatibility.md). Test a corrected writer with released readers and ordinary edits in both directions. Include saved rooms and the exact conflict. An older writer can still have its original defect. A corrected write can remain compatible if both readers interpret it identically. An unchanged byte layout does not prove equal interpretation. If the same room gives different content, classify the change as `migration-required` and identify each affected version field. Never assign a format bump solely because a test fails.

Group incompatible fixes on `collaboration-format-next`. Share each unpublished field increment across the batch. Keep one decision per change. Test the combined candidate against the published catalog. Verify old-client refusal before applying updates, backup, migration, reopen, further edits, and rollback. Keep the existing 30-day interval and documented emergency exception. This proposal requests no early release. An upgrade cannot infer missing history from an exported DOCX. Document any limits on recovery.

## Alternatives

- Replacing Yjs still requires rules for paragraph identity, review decisions, and undo. There is no evidence that transport replacement fixes these cases.
- Running every pair of commands on every commit multiplies story, order, and history combinations. Use a small required set and a broader seeded run.
- A runtime catalog duplicates the store and adds input cost. Keep ownership in the modules and make the development catalog fail on drift.

ECMA-376 Part 1 describes `w:p` (CT_P, §17.3.1.22), `w:r` (CT_R, §17.3.2.25), and `w:t` (CT_Text, §17.3.3.31). Paragraph marks use `w:ins` and `w:del` (CT_TrackChange, §§17.13.5.20 and 17.13.5.15). The product defines concurrency outcomes.
