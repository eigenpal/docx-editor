# Keep text in place when a paragraph break changes

The [production plan](../collaboration-paragraph-boundaries/proposal.md) uses these results. Its [first task](../collaboration-paragraph-boundaries/tasks.md#1-reproduce-the-remaining-failure) targets joins where both paragraphs contain text.

**Recommendation.** Keep Yjs, the document store, and the public API. Put each paragraph join under one placement rule. Record the intended operation, the break, and which text each edit observed. Start with a narrow change that keeps the room structure. Compare its results and cost with a different representation before making another format change.

**Alternative under test.** Use one ordered sequence of text and paragraph breaks within each editable container. A join changes the visibility of one break. A split restores one hidden break or inserts a distinct break. Neither operation needs to copy the text on its right.

This is a test of a different room representation. It gives no approval for a format change. Keep the existing join repair on the next format branch while we test this design.

## Why this problem repeats

Each paragraph owns shared text. Joining paragraphs can write the same character into a second shared text and remove the original. The reader then decides which copy appears. It must also place edits that arrive later. The writer, undo handler, and cached editor view all need the same answer.

Three earlier fixes cover related cases. [PR #2417](https://github.com/eigenpal/docx-editor/pull/2417) fixed undo after an earlier join. [PR #2474](https://github.com/eigenpal/docx-editor/pull/2474) preserved typing when another participant undid a join. [PR #2482](https://github.com/eigenpal/docx-editor/pull/2482) followed typing after someone deleted its anchor. [Issue #2947](https://github.com/eigenpal/docx-editor/issues/2947) exposes the empty paragraph case. It never had a character to follow.

A replicated update can arrive intact while every editor and export omits the same character. A reconnect or a different provider cannot fix a rule that places that character nowhere.

## What changes in the model

Start with three paragraphs. The first contains P, the second is empty, and the third contains DEF.

| Step | What a participant sees | What the proposed room keeps |
| --- | --- | --- |
| Start | `[P][][DEF]` | Two distinct breaks, even with no text between them |
| Alice edits offline | `[P][X][DEF]` | X between the original breaks |
| Bob joins DEF into the empty paragraph | `[P][DEF]` | A join for the second break, with DEF still in place |
| Bob appends ! and joins again | `[PDEF!]` | A join for the first break, with ! after F |
| Alice reconnects | `[PXDEF!]` | X still between the two breaks, both hidden |
| Bob undoes his last join | `[P][XDEF!]` | The first break visible again |

Use stable logical identities for text. A Yjs item ID can change on redo. Give each break a stable identity that survives an empty paragraph and a deleted neighbor. Keep each join contribution separate. A break remains hidden while any effective join names it. A split can suppress the contributions it observed. Undo removes only the local contribution. Two participants can then undo the same join independently.

Keep the canonical tree as the editor's document. Materialize ordinary paragraphs, runs, text, and paragraph marks for the store and DOCX. Do not write collaboration markers to DOCX. Centralize the rule that maps a break and its neighboring content to visible paragraphs. Use that result for local reads, remote reads, cursors, history, and export.

Start with consecutive sibling paragraphs in one container. Stop at a table, cell, story, or structural control boundary. Keep the store's restriction on joins across cells. Check paragraph identity, properties, list state, section boundaries, review marks, and unsupported XML independently.

Share placement of the text. Keep the store's property rules for each command. [Backspace](../../../packages/core/src/store/store/tree-op-apply.ts) retains the first paragraph's properties and transfers the section mark. [Rejecting a suggested break](../../../packages/core/src/store/store/revision-paragraph-merge.ts) can keep the first identity and the last paragraph's properties. Clearing a table cell deliberately removes content. The writer must distinguish clearing from a join before either command removes the paragraphs.

## What we measured

The editor baseline uses main at `8c51a84231`. The repair column records the separate [staged repair](https://github.com/eigenpal/docx-editor/pull/2958). The tests require no checkout of that branch. The [baseline file](../../../scripts/collaboration/experiments/paragraph-breaks/known-failures.jsonl) records 244 schedules. Seven match the requirement on main. The other 237 reproduce known failures. Many stop at the same prerequisite. A passing baseline check verifies the recorded outcomes, including the failures.

The [replay](../../../scripts/collaboration/experiments/paragraph-breaks/compare.ts) uses 33 short synthetic cases and both orders of client IDs. Twenty-four cases reorder four joins across three empty paragraphs. The other nine cover distinct operations, including deliberate deletion, a split, and duplicate typing. These cases target known faults. They do not measure their frequency in real documents.

Each case requires the specified text and paragraph order after delivery, undo, and redo. The adapter checks each command's position and local text before delivery. Both live readers and a fresh reader must agree. The editor runs compare all three saved documents and reopen each one.

| Reader | Cases that matched | Observation |
| --- | --: | --- |
| Editor at `8c51a84231` | 5 of 66 | Both editors and both exports can lose X. |
| Editor with the staged repair | 66 of 66 | The current representation can handle these cases with additional placement rules. |
| Plain text with break deletion | 64 of 66 | One undo restores a break that another participant also removed. |
| Plain text with retained breaks | 66 of 66 | The original characters stay in place through joins and undo. |

The [sequence experiment](../../../scripts/collaboration/experiments/paragraph-breaks/sequence.ts) uses real Yjs updates and local undo. It handles plain text only. It has no DOCX reader, formatting, tracked changes, or selection handling. A separate [test](../../../scripts/collaboration/experiments/paragraph-breaks/sequence.test.ts) checks normal, reversed and duplicated, and merged deliveries. It covers six client orders for three writers and both first recipients of the offline update. It also checks four equal characters by identity.

### Copying the right paragraph changes the update size

The [size check](../../../scripts/collaboration/experiments/paragraph-breaks/update-size.ts) compares a single Backspace with either paragraph empty. Both editor runs start with a synthetic DOCX and two disconnected editors. Bob joins the paragraphs. The check encodes the difference from his previous Yjs state vector. Both editors must agree on the text and the reopened DOCX after delivery.

| Empty paragraph | ASCII characters in the other paragraph | Editor at `8c51a84231` | Staged repair | Plain text with retained breaks |
| --- | --: | --: | --: | --: |
| Left | 1 | 221 B | 284 B | 26 B |
| Left | 1,000 | 1,228 B | 1,291 B | 26 B |
| Left | 100,000 | 100,235 B | 100,298 B | 26 B |
| Right | 1 | 23 B | 90 B | 26 B |
| Right | 1,000 | 25 B | 96 B | 26 B |
| Right | 100,000 | 27 B | 102 B | 26 B |

The editor copies the right paragraph's characters into the left paragraph. The repair adds 63 bytes in these three cases with an empty left paragraph. The copy accounts for most of the large update. The retained-break model writes a contribution to hide the break. It leaves both text spans in place.

Two runs with fixed client IDs gave the same sizes. The editor includes document metadata. The model has only plain text, breaks, and join contributions. The measurement excludes network framing. It does not measure saved room size, memory, or input latency. The experimental reader still scans the entire sequence.

### A retained break alone changes undo

Start with `[A][][D]`. Alice types XY offline. Bob removes the first break. Alice reconnects and edits the received paragraph to read `[AX!Y][D]`. Bob undoes the join.

- The repaired editor keeps Alice's edit in place and shows `[AX!Y][][D]`.
- The retained break alone returns to its original position and shows `[A][X!Y][D]`.

Both preserve every character. PB-07 requires an insertion inside XY to keep that observed span together. Main loses XY before the edit. The proposal therefore specifies the required result independently.

### Which edits affect ownership

Start with `[A][]`. Alice types XY while Bob joins. Carol receives `[AXY]` and edits it. Bob receives her edit and undoes the join. The [ownership rule](../collaboration-paragraph-boundaries/design.md#which-edits-keep-text-after-undo) distinguishes a continuation from an edit elsewhere.

| Carol's edit             | Proposed result after undo | Staged repair after undo |
| ------------------------ | -------------------------- | ------------------------ |
| Insert q before A        | `[qA][XY]`                 | `[qAXY][]`               |
| Insert q between A and X | `[Aq][XY]`                 | `[AqXY][]`               |
| Insert q between X and Y | `[AXqY][]`                 | `[AXqY][]`               |
| Insert q after Y         | `[AXYq][]`                 | `[AXYq][]`               |
| Delete X                 | `[A][Y]`                   | `[AY][]`                 |
| Make X bold              | `[A][XY]` with bold X      | `[AXY][]` with bold X    |

These six edits use all six client orders. The staged repair matches 12 of these 36 schedules. The model matches all 36. Main loses XY before Carol edits in every case. The staged repair keeps all received text after any of these edits. The proposed rule avoids moving untouched text because someone edited another part of the paragraph. This choice needs compatibility review.

### A split can restore a hidden break

Bob joins `[A][B]`. Alice receives `[AB]` and presses Enter between the letters. Bob receives `[A][B]` and undoes his join. Main and the staged repair show `[A][B][]` in both client orders. Deleting the break in the plain model gives `[A][][B]`. PB-05 requires `[A][B]` through Bob's undo and redo. The retained model restores the unique hidden break between visible characters and passes both orders. It does not resolve several hidden breaks at the same offset.

### One saved position cannot identify the observed text

Carol types Z in the same empty paragraph offline. Alice cannot see Z when she edits XY. After Bob's undo, the repaired editor keeps X!Y with A and returns Z to its original paragraph. We verified this in two editors and a late reader. All six client orders passed with Carol reconnecting before or after undo.

The [ownership experiment](../../../scripts/collaboration/experiments/paragraph-breaks/ownership.test.ts) tests two representations of Alice's observation in isolation. It omits the unaffected paragraph D. A relative position after Y gives the expected split in six of twelve schedules. In the other six, Z sorts before X. A single cut then gives `[AZX!Y][]`. It cannot produce `[AX!Y][Z]` without changing the order.

The set of observed Yjs item IDs works in all twelve schedules for one edit. It fails in all twelve after Alice undoes and redoes ! before Bob undoes his join. Redo creates a different item ID. The stored set puts ! on the wrong side, even when every reader agrees.

### Test logical identity across restoration

The [history replay](../../../scripts/collaboration/experiments/paragraph-breaks/history.ts) runs three histories with both delivery orders and all six client orders. Each includes edits on both sides after restoring the break. The [text model](../../../scripts/collaboration/experiments/paragraph-breaks/observed-text.ts) assigns each letter an identity that survives redo. Each edit records the visible letters it keeps. Undo withdraws only that edit's observation.

| Alice's action before Bob undoes his join | Required text after Bob's undo |
| --- | --- |
| Undo and redo ! | `[AX!Y][Z]` |
| Insert ? after ! and undo ? | `[AX!Y][Z]` |
| Undo both ? and ! | `[A][XYZ]` or `[A][ZXY]`, according to the original concurrent insert order |

The model and the staged repair both matched all 36 schedules. The editor used real sessions, fresh readers, and saved and reopened DOCX. At `8c51a84231` the editor lost XY at the first join in every schedule. These histories share that first step. They do not represent 36 distinct losses.

The model uses a Yjs array with one record per letter and full reads for a single break. It provides a reference result. It cannot meet the editor's cost requirements at document scale. First test the [existing logical identities](../../../packages/pro/src/collaboration/document/paragraph-text-identity.ts) and explicit join records. Measure compact spans, retention through repeated edits, and invalidation on undo. Include formatting, subsequent joins, and mixed content before selecting a production design.

### Check the first delivery separately

Start with `[A][][D]`. Alice types 1 in the empty paragraph, then 0 after A. Bob removes the first break. Deliver only 1. Bob sees `[A1][D]` and makes 1 bold. After delivery, require `[A01][D]` through undo and redo of the formatting. Also deliver the left digit first while Bob joins D. The first result must be `[A0D]` before the right digit arrives. A final check alone misses a temporary reversal.

The [partial delivery cases](../../../scripts/collaboration/experiments/paragraph-breaks/cases.ts) vary which side arrives first. In the first family, Alice types 12 after A, then x in the next empty paragraph. Bob joins the paragraphs, receives only 12, and splits between 1 and 2. Require `[A1][2x]`. A later 3 from the same left paragraph must give `[A1][23x]`.

Reverse the sides. Alice types 12 in the empty paragraph, then x after A. Bob joins, receives only 12, and inserts ! after A. He splits between 1 and 2. Both inserts follow A, so their order depends on the client IDs. Both must precede 1. Keeping only the last position Bob saw can move x behind 1. With two breaks, the position also depends on which paragraph arrived first.

Also deliver both initial inserts before the last keystroke. Alice types 12 on the left and xy on the right. Bob joins, sees A12xy, and splits between x and y. A delayed 3 after 2 must give `[A123x][y]`. If Carol also continues 2, both inserts must precede x. The repaired editor tests both arrival orders for all six client orders.

Check delivery between joins, too. Start with `[A][][][D]`. Alice types XY in the first empty paragraph and Z in the second. Bob removes one break, receives X, then removes the next break. Bob must see `[AXYZ][D]` on reconnect. A rule that treats X as the end of the earlier paragraph gives `[AXZY][D]`. The staged repair keeps the original boundary for the whole group.

Check the visible text before deleting another break. Start with `[A][][][]`. Alice types 1 after A and 2 in the third paragraph. Bob removes two breaks. After receiving Alice's edits, he sees `[A12][]`. Removing the last break must give `[A12]`. Moving only one of the two earlier boundaries can change 12 to 21. The repair keeps those boundaries together. Another variant delays X in the second paragraph and Z in the fourth. It must give `[A1X2Z]`.

The pilot runs 50 cases with Alice sending first in both client orders. It checks Bob's view before the next command. A wrong view stops that replay. At `8c51a84231`, the first difference occurred at the initial delivery in 48 schedules. Another 52 first differed after reconnect. The staged repair and the retained-break model matched all 100. The deletion model matched 98. Its two differences only changed the order of x and ! for fixed IDs. Neither lost a character. The two PB-05 schedules deliver Bob's edit first. Together these groups give 102 partial delivery schedules.

These cases check the editor's visible text at first delivery. After reconnect, undo, and redo, they also check a fresh reader and reopened DOCX. The model tests repeat the schedules with reversed and duplicated, normal, and merged deliveries. The model does not serialize DOCX.

### Test populated paragraphs separately

Bob sees `[A0][X][D]`. Alice appends 9 to the first paragraph and ! to the second while offline. Bob removes the first break. The 9 belongs after 0 and before X. Neither participant chose a position between ! and D for that digit.

Run this case twice. First, put 0 and X in the original document. Then start with `[A][][D]` and deliver Alice's 0 and X before Bob removes the break. Both paragraphs contain text at the join in both cases.

With Bob's lower client ID, both editors and exports show `[A0X!9][D]` on both revisions. Undo gives `[A09][X!][D]` and redo repeats the error. With Alice's lower ID they show `[A09X!][D]` as required. Both plain text models pass all four schedules. The join repair targets empty paragraphs. These four controls remain separate from the 100 partial deliveries. The `--populated --verify-editor` command fails on both editor revisions.

This is a reason to test retained breaks beyond the empty case. They let a delayed character keep its position relative to the original break. They still need a rule for edits that cross a hidden break and survive undo.

### Other boundaries need their own rules

[PR #2761](https://github.com/eigenpal/docx-editor/pull/2761) and [PR #2916](https://github.com/eigenpal/docx-editor/pull/2916) involve moving text across containers. A retained paragraph break alone cannot move text out of a deleted table. Record a move with its source range, destination, and stable operation identity. Ordinary paste creates independent content. Explicit deletion consumes only the content covered by the command's conflict rule. Require a separate decision for concurrent removal of a container and edits inside it.

## Conditions for a production trial

1. **Preserve content.** Account for each accepted insertion once, at an allowed position. Explain every removal through a command or a documented conflict rule. Check equal characters before export. Refuse an unsupported operation before writing shared state.
2. **Preserve behavior.** Replay joins, splits, tracked rejection, formatting, undo, selection, and reconnect through real editors. Check fresh readers, saved rooms, and DOCX after each step. Include the undo decision above.
3. **Bound work.** Index visible text lengths and visible break counts by range in each container. Invalidate affected ranges from the transaction. Compare work counters with the [existing budgets](../full-document-yjs-collaboration/collaboration-budgets.md). Measure long sessions, saved bytes, and observed input latency against 200 ms. Reject a design that reads the entire story per key.
4. **Bound history.** Retain identities while an offline writer, saved generation, or undo item can reference them. Compact only at a coordinated checkpoint with an explicit stale-client recovery path. Bound input size, nesting, and reference validation. Fail visibly on malformed or unsupported states.
5. **Compare both readers.** Keep experiments outside production. Feed one synthetic command stream into isolated rooms. Compare the independent expected result after each command and delivery. A second writer must never update a live room during this experiment.
6. **Limit migrations.** First test a compatible change with released readers. If stored state needs different interpretation, use the [compatibility policy](../../../docs/architecture/collaboration-compatibility.md). Test one coordinated upgrade, old-client refusal, backup, reopen, further edits, and rollback. Combine ready changes into one unpublished batch. Do not wait for an unproven replacement to fix a known loss. Keep old data until recovery checks pass.

## Repeat the experiment

Run these commands from the repository root with its pinned Bun version. Start with the baseline. Its exit status checks for changes to known failures.

```sh
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --baseline
bun test ./scripts/collaboration/experiments/paragraph-breaks/sequence.test.ts
bun test ./scripts/collaboration/experiments/paragraph-breaks/ownership.test.ts
bun test ./scripts/collaboration/experiments/paragraph-breaks/editor.test.ts
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --list
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --case 'edited suffix'
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --json
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --partial --case 'right first/split'
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --partial --json
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --populated --json
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --history --json
bun ./scripts/collaboration/experiments/paragraph-breaks/update-size.ts
```

Use `--partial` for the partial delivery cases. Use `--populated` for joins between two populated paragraphs. Use `--history` for the three-writer histories. Use `--list` to find names. Use `--case` to select one. The baseline requires all schedules. The comparison reads the editor in the same checkout. To compare another revision, use the same experiment files with that revision's editor sources. The default report shows differences without making a release decision. Add `--verify-editor` to fail on any editor mismatch. A broken command, disagreement between readers, or failed export always fails the command. The break deletion model is a negative control.

ECMA-376 Part 1 defines `w:p` (CT_P, §17.3.1.22), `w:r` (CT_R, §17.3.2.25), and `w:t` (CT_Text, §17.3.3.31). Paragraph marks use `w:ins` and `w:del` (CT_TrackChange, §§17.13.5.20 and 17.13.5.15). Formatting uses `w:b` (CT_OnOff, §17.3.2.1). Table cells use `w:tc` (CT_Tc, §17.4.65). The editor owns the concurrency rules.
