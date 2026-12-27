# Keep text in place when a paragraph break changes

The [production plan](../collaboration-paragraph-boundaries/proposal.md) uses these results. Its [first task](../collaboration-paragraph-boundaries/tasks.md#1-reproduce-the-remaining-failure) targets joins where both paragraphs contain text.

**Recommendation.** Keep Yjs, the document store, and the public API. Put each paragraph join under one placement rule. Record the intended operation, the break, and the original side of each edit. Start with a narrow change that keeps the room structure. Compare its results and cost with a different representation before making another format change.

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

[PR #2958](https://github.com/eigenpal/docx-editor/pull/2958) merged into `collaboration-format-next` at `a475d20744`. The [promotion checks](../collaboration-paragraph-boundaries/design.md#before-promotion) still apply. The counts below describe schedules. Several schedules can expose the same failure.

The editor baseline uses main at `8c51a84231`. The repair column records the separate [staged repair](https://github.com/eigenpal/docx-editor/pull/2958). The tests require no checkout of that branch. The original baseline covers 322 schedules. On that revision, 67 match the requirement and 255 reproduce known failures. Many stop at the same prerequisite. A passing baseline check verifies the recorded outcomes, including the failures.

The original [replay](../../../scripts/collaboration/experiments/paragraph-breaks/compare.ts) uses 33 short synthetic cases and both orders of client IDs. Twenty-four cases reorder four joins across three empty paragraphs. The other nine cover distinct operations, including deliberate deletion, a split, and duplicate typing. These cases target known faults. They do not measure their frequency in real documents.

Each case requires the specified text and paragraph order after delivery, undo, and redo. The adapter checks each command's position and local text before delivery. Both live readers and a fresh reader must agree. The editor runs compare all three saved documents and reopen each one.

| Reader | Cases that matched | Observation |
| --- | --: | --- |
| Editor at `8c51a84231` | 5 of 66 | Both editors and both exports can lose X. |
| Editor with the staged repair | 66 of 66 | The current representation can handle these cases with additional placement rules. |
| Plain text with break deletion | 64 of 66 | One undo restores a break that another participant also removed. |
| Plain text with retained breaks | 66 of 66 | The original characters stay in place through joins and undo. |

The [sequence experiment](../../../scripts/collaboration/experiments/paragraph-breaks/sequence.ts) uses real Yjs updates and local undo. The pair fixtures use plain text. The model has no DOCX reader, tracked changes, or selection handling. A separate [test](../../../scripts/collaboration/experiments/paragraph-breaks/sequence.test.ts) checks normal, reversed and duplicated, and merged deliveries. It covers six client orders for three writers and both first recipients of the offline update. It also checks four equal characters by identity.

### Adjacent joins in populated paragraphs

Number the breaks in `[One ][two ][three ][four]` from 1 to 3. Two authors work offline. Each removes at least one break. Each break disappears exactly once. Delivery and redo must keep all four words in order. Undo must restore only Bob's last break.

The six removal orders and two ways to divide each order give 12 cases. Both client orders give 24 schedules. At `f211e29e60`, 16 pass. Eight lose `four` on delivery and redo. The staged repair at `a475d20744` loses `four` in the same eight schedules. One author removes the middle break while the other removes both outer breaks. Both live editors, a fresh reader, and reopened files agree on the loss.

The [baseline file](../../../scripts/collaboration/experiments/paragraph-breaks/known-failures.jsonl) includes these schedules. Of 346 schedules, 83 match and 263 have recorded failures. The [PB-28 requirement](../collaboration-paragraph-boundaries/specs/collaboration-paragraph-boundaries/spec.md) always requires `four`. This strict replay returns an error while the word is missing.

```sh
bun ./scripts/collaboration/experiments/paragraph-breaks/compare.ts --replay 'offline/adjacent joins/A2/B13, A=1, B=2' --json
```

### Join into a paragraph that Undo restores

For CC-61, start with `[A][B][C][Z]`. Alice and Carol join A and B independently. Bob receives Alice's change and Carol's Undo before Alice restores her deletion. The original B can be empty on Bob's screen. Its text already appears after A.

Bob joins the paragraph immediately before C with C. Once everyone receives the changes, require `[ABC][Z]`. Bob's Undo restores `[AB][C][Z]`, and Redo restores `[ABC][Z]`. Run the same test with a deliberate deletion of C. The empty paragraph must remain, and C must stay absent until Bob undoes the deletion.

Run `bun test ./packages/pro/src/collaboration/__tests__/document-join-restored-side.test.ts`. Check both client orders, with and without delivery of Carol's join before her Undo. Check that bold B never makes C bold. Compare live editors, a fresh session, and reopened files.

The writer uses an existing position after the hidden original B. Compare both writers with released readers. Keep three cases separate. An initially empty paragraph has no original character to follow. Typing before delivery can still hide part of C. Undo by Alice can still put C on the wrong side.

### Type after undo or a split

A restored paragraph can show the right text and still place the next character incorrectly. For PB-28, join AB and CD. Join the next paragraph or split CD, then undo that operation.

Have each author insert x and y as separate commands at every gap in ABCD. Do not reset the caret between commands. Check the author's text after each command. Also join three words in reverse order and undo around a peer's insertion.

For the split cases, join `[AB][CD][EF]` in both orders.

1. Split after B, C, or D. Type x and y after the first character on the right. After a split at C, expect `[ABC][DxEF]`, then `[ABC][DxyEF]`.
2. Repeat the split after C and type without moving the caret. Expect `[ABC][xDEF]`, then `[ABC][xyDEF]`.

Compare both editors, a fresh reader, and reopened DOCX files after each key. Repeat after undo and redo of y.

Keep both authors connected. Check the following commands in both client ID orders.

1. Alice joins `[AB][CD]`. Bob splits after B (PB-05) or C (PB-28). Bob undoes first. Expect `[ABCD]`. Alice undoes next. Expect `[AB][CD]`.
2. Alice joins `[Hello][world]`. Bob inserts `_` after Hello. Alice splits after He. Expect `[He][llo_world]`.
3. Alice joins `[AB][CD]`. Bob splits after A, deletes B, and types x at the caret. Expect `[A][xCD]`.
4. Alice joins `[A][BC]` and deletes A. Bob splits after B. Alice undoes her deletion. Expect `[AB][C]`.
5. Alice joins CDE and FG in `[AB][CDE][FG]` and splits after D. Bob rejoins CD and EFG. Alice joins AB and CDEFG. Bob undoes his join. Expect `[ABCD][EFG]`.

For PB-29, start with `[A][B][C]`. Alice joins A and B. Bob deletes A. Alice joins B and C.

- If Bob undoes first, A returns before B in `[ABC]`. Alice's undo then gives `[AB][C]`.
- If Alice undoes first, the break returns in `[B][C]`. Bob's undo then gives `[AB][C]`.

Redo in reverse order. Expect `[BC]` after both commands. Repeat with whole words. Also delete across the former first break, leaving some text before the second join.

Compare both editors, the fresh reader, and all three reopened DOCX files after each command. Repeat the comparison after each undo and redo.

```sh
bun test ./scripts/collaboration/experiments/paragraph-breaks/type-after-undo.test.ts
```

For the undo cases, compare the same readers after both insertions. Repeat after undo and redo of the second insertion. Run the adjacent join schedules separately to check offline delivery.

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

### Check two writers after undo

Run the [mixed scenario](../../../scripts/collaboration/scenarios.mjs) with the candidate and a release that uses the same format. For example, version `2.46.0` uses `docx-collaboration:1.6.6.2`.

```sh
bun run build:packages
bun run notices:generate
bun run collaboration:test --release 2.46.0
```

Carol presses Enter at the end of the first paragraph. Alice types `xy` in the empty paragraph. Carol undoes Enter. Deliver the undo in order. This check does not cover reordered undo updates. All three participants must see `xy` at the end of the original paragraph.

Disconnect Alice and Bob. Alice types `!` between `x` and `y`. Bob types `?` after the first letter of the original paragraph. Check each local edit before reconnecting. Send each update twice. Check Carol’s editor and export after each edit. Replay the same updates in reverse writer order from her saved state. The first paragraph must start with `A?B` and end with `x!y`. Check the entire text in each editor, each exported file, and a fresh session.

One writer can copy `xy` into the first paragraph while another edits the original text in place. This can move `!` after `y` even if both editors and the saved file agree. A test with one writer and several readers misses this conflict.

In a mixed room, run one version on two peers and the other on the third peer. Rotate the third peer through all three roles. Exchange the versions and repeat. Each seed covers both delivery orders. The two default seeds vary client IDs.

Check the [shard report](../../../docs/architecture/collaboration-compatibility.md#check-writer-coverage). Each seed needs two room creators, three version assignments per creator, and both delivery orders. Count an order only after Carol receives both copies and verifies her editor and export after each writer. Reject an omitted or repeated assignment even if the total count matches.

This check ends before redo. Redo must restore the second paragraph with `x!y` in it. Test that placement separately.

### A retained break alone changes undo

Start with `[A][][D]`. Alice types XY offline. Bob removes the first break. Alice reconnects and edits the joined paragraph to read `[AX!Y][D]`. Bob undoes his join.

- The staged repair keeps the edited text on the left and shows `[AX!Y][][D]`.
- The retained break restores the original sides and shows `[A][X!Y][D]`.

Both preserve every character. The [proposed undo rule](../collaboration-paragraph-boundaries/design.md#which-edits-keep-text-after-undo) selects the second outcome. It keeps X!Y together on the same side regardless of delivery. Main loses XY before the edit when Bob joins an empty paragraph.

### Which edits affect ownership

Start with `[A][]`. Alice types XY while Bob joins. Carol receives `[AXY]` and edits it. Bob receives her edit and undoes the join. Compare this with an original `[A][XY]` and an update that gives Bob XY before joining. In all three cases Carol sees the same text.

| Carol's edit | Proposed result after undo | Staged repair with XY arriving late | Both versions with XY visible before joining |
| --- | --- | --- | --- |
| Insert q before A | `[qA][XY]` | `[qAXY][]` | `[qA][XY]` |
| Insert q between A and X | `[Aq][XY]` | `[AqXY][]` | `[Aq][XY]` |
| Insert q between X and Y | `[A][XqY]` | `[AXqY][]` | `[A][XqY]` |
| Insert q after Y | `[A][XYq]` | `[AXYq][]` | `[A][XYq]` |
| Delete X | `[A][Y]` | `[AY][]` | `[A][Y]` |
| Make X bold | `[A][XY]` with bold X | `[AXY][]` with bold X | `[A][XY]` without bold |

Each row uses all six client orders. In the 36 late cases, main loses XY before Carol edits. The staged repair keeps the entire joined paragraph after any of these edits. In the 72 other cases, both editors match 60 results. The 12 formatting cases lose bold on undo and restore it on redo. Live readers, a fresh reader, and reopened documents agree on the loss. A text check alone misses it.

The [retained model](../../../scripts/collaboration/experiments/paragraph-breaks/history-model.ts) matches all 108 schedules. It uses one break and a direct bold mark on X. This gives no evidence about rich styles, arbitrary ranges, bindings, or DOCX serialization in that model.

### A split can restore a hidden break

Bob joins two paragraphs. Alice receives the result and presses Enter at the original break. Bob receives the two paragraphs and undoes his join. PB-05 requires the two original paragraphs through his undo and redo.

| Start    | Main and staged repair after undo | Required result and retained model |
| -------- | --------------------------------- | ---------------------------------- |
| `[A][B]` | `[A][B][]`                        | `[A][B]`                           |
| `[A][]`  | `[A][][]`                         | `[A][]`                            |
| `[][B]`  | `[][B][]`                         | `[][B]`                            |
| `[][]`   | `[][][]`                          | `[][]`                             |

Both client orders give the same result. The model restores one unique hidden break, including at a paragraph edge. It does not resolve several hidden breaks at the same offset. The [model tests](../../../scripts/collaboration/experiments/paragraph-breaks/sequence.test.ts) also withdraw Alice's split. The break stays visible after Bob's undo. It disappears if Bob has redone his join.

Enter also has its own paragraph properties. The [editor control](../../../scripts/collaboration/experiments/paragraph-breaks/editor.test.ts) starts with centered A and end-aligned B. Bob joins them. Alice splits between A and B. Both editors, a fresh reader, and their reopened documents show two centered paragraphs. This check covers the split before Bob's undo.

### One saved position cannot identify the observed text

We also tested the alternative that keeps edited text on the left. Carol types Z in the same empty paragraph offline. Alice cannot see Z when she edits XY. The staged repair keeps X!Y with A and returns Z to its original paragraph. A single cut after Y cannot identify this assignment when Z sorts before X.

The [comparison](../../../scripts/collaboration/experiments/paragraph-breaks/ownership.test.ts) tests two representations of this alternative in isolation. A relative position after Y gives the staged split in six of twelve schedules. The other six give `[AZX!Y][]`. Observed Yjs item IDs work in all twelve for one edit. They fail in all twelve after Alice undoes and redoes ! because redo changes its physical identity. Keeping the original sides avoids recording a separate set of observed identities for each edit.

### Test logical identity across restoration

The [history replay](../../../scripts/collaboration/experiments/paragraph-breaks/history.ts) also runs three author histories with both delivery orders and all six client orders. Each includes edits on both sides after restoring the break. Carol types Z in the original right paragraph without seeing Alice's XY.

| Alice's action before Bob undoes his join | Required text after Bob's undo | Staged repair    |
| ----------------------------------------- | ------------------------------ | ---------------- |
| Undo and redo !                           | `[A][X!YZ]` or `[A][ZX!Y]`     | `[AX!Y][Z]`      |
| Insert ? after ! and undo ?               | `[A][X!YZ]` or `[A][ZX!Y]`     | `[AX!Y][Z]`      |
| Undo both ? and !                         | `[A][XYZ]` or `[A][ZXY]`       | Same as required |

For each set of identities, the order must stay the same across deliveries. The model matches all 36 schedules. The repair matches 12. On main the first join loses XY in all 36. These histories share that prerequisite. They do not represent 36 distinct losses.

The [sequence model](../../../scripts/collaboration/experiments/paragraph-breaks/sequence.ts) uses Yjs text, embedded breaks, and separate join contributions. The model scans the sequence. Measure indexed reads, retention, invalidation, and rich content before selecting a production design.

### Check which author owns an identical letter

[PB-04](../collaboration-paragraph-boundaries/specs/collaboration-paragraph-boundaries/spec.md#scenario-pb-04-equal-text-loses-its-neighbor) distinguishes two copies of X by their authors. All readers can show `[XXR]` after a swap. Even deleting either X gives the same visible `[XR]`.

1. Start with `[L][R]`. Alice appends X to L. Bob inserts X before R while disconnected.
2. Carol receives both changes, deletes L, and removes the break. Require `[XXR]`.
3. Carol deletes the first X. Alice undoes her insertion. Require `[XR]` until Bob undoes his insertion, leaving `[R]`.
4. Repeat in a fresh room. Carol deletes the second X. Bob's undo must leave `[XR]`. Alice's undo must leave `[R]`.

Run the [peer test](../../../scripts/collaboration/experiments/paragraph-breaks/equal-text.test.ts) separately from the recorded schedules.

```sh
bun test ./scripts/collaboration/experiments/paragraph-breaks/equal-text.test.ts
```

The test varies all six client ID orders and both delivery orders independently. It compares live readers, a fresh reader, and reopened DOCX files. The undo steps check ownership through editor commands. The DOCX cannot identify who inserted an untracked letter.

### Check the first delivery separately

Start with `[A][][D]`. Alice types 1 in the empty paragraph, then 0 after A. Bob removes the first break. Deliver only 1. Bob sees `[A1][D]` and makes 1 bold. After delivery, require `[A01][D]` through undo and redo of the formatting. Also deliver the left digit first while Bob joins D. The first result must be `[A0D]` before the right digit arrives. A final check alone misses a temporary reversal.

The [partial delivery cases](../../../scripts/collaboration/experiments/paragraph-breaks/cases.ts) vary which side arrives first. In the first family, Alice types 12 after A, then x in the next empty paragraph. Bob joins the paragraphs, receives only 12, and splits between 1 and 2. Require `[A1][2x]`. A later 3 from the same left paragraph must give `[A1][23x]`.

Reverse the sides. Alice types 12 in the empty paragraph, then x after A. Bob joins, receives only 12, and inserts ! after A. He splits between 1 and 2. Both inserts follow A, so their order depends on the client IDs. Both must precede 1. Keeping only the last position Bob saw can move x behind 1. With two breaks, the position also depends on which paragraph arrived first.

Also deliver both initial inserts before the last keystroke. Alice types 12 on the left and xy on the right. Bob joins, sees A12xy, and splits between x and y. A delayed 3 after 2 must give `[A123x][y]`. If Carol also continues 2, both inserts must precede x. The repaired editor tests both arrival orders for all six client orders.

Check delivery between joins, too. Start with `[A][][][D]`. Alice types XY in the first empty paragraph and Z in the second. Bob removes one break, receives X, then removes the next break. Bob must see `[AXYZ][D]` on reconnect. A rule that treats X as the end of the earlier paragraph gives `[AXZY][D]`. The staged repair keeps the original boundary for the whole group.

Check the visible text before deleting another break. Start with `[A][][][]`. Alice types 1 after A and 2 in the third paragraph. Bob removes two breaks. After receiving Alice's edits, he sees `[A12][]`. Removing the last break must give `[A12]`. Moving only one of the two earlier boundaries can change 12 to 21. The repair keeps those boundaries together. Another variant delays X in the second paragraph and Z in the fourth. It must give `[A1X2Z]`.

The pilot runs 50 cases with Alice sending first in both client orders. It checks Bob's view before the next command. A wrong view stops that replay. At `8c51a84231`, the first difference occurred at the initial delivery in 48 schedules. Another 52 first differed after reconnect. The staged repair and the retained-break model matched all 100. The deletion model matched 98. Its two differences only changed the order of x and ! for fixed IDs. Neither lost a character. The eight PB-05 schedules deliver Bob's edit first. Together these groups give 108 partial delivery schedules.

These cases check the editor's visible text at first delivery. After reconnect, undo, and redo, they also check a fresh reader and reopened DOCX. The model tests repeat the schedules with reversed and duplicated, normal, and merged deliveries. The model does not serialize DOCX.

### Test populated paragraphs separately

Bob sees `[A0][X][D]`. Alice appends 9 to the first paragraph and ! to the second while offline. Bob removes the first break. The 9 belongs after 0 and before X. Neither participant chose a position between ! and D for that digit.

Run this case twice. First, put 0 and X in the original document. Then start with `[A][][D]` and deliver Alice's 0 and X before Bob removes the break. Both paragraphs contain text at the join in both cases.

With Bob's lower client ID, both editors and exports show `[A0X!9][D]` on both revisions. Undo gives `[A09][X!][D]` and redo repeats the error. With Alice's lower ID they show `[A09X!][D]` as required. Both plain text models pass all four schedules. The join repair targets empty paragraphs. These four controls remain separate from the 100 partial deliveries. The `--populated --verify-editor` command fails on both editor revisions.

This is a reason to test retained breaks beyond the empty case. They let a delayed character keep its position relative to the original break. They still need a rule for edits that cross a hidden break and survive undo.

### Other boundaries need their own rules

[PR #2761](https://github.com/eigenpal/docx-editor/pull/2761) and [PR #2916](https://github.com/eigenpal/docx-editor/pull/2916) involve moving text across containers. A retained paragraph break alone cannot move text out of a deleted table. Record a move with its source range, destination, and stable operation identity. Ordinary paste creates independent content. Explicit deletion consumes only the content covered by the command's conflict rule. Require a separate decision for concurrent removal of a container and edits inside it.

### Check where text goes after undo

Find the tests for the history step, the deletion filter, and text placement.

```sh
bun run check:collaboration --list \
  --path packages/pro/src/collaboration/document/history-undone.ts \
  --path packages/pro/src/collaboration/document/undo-delete-filter.ts \
  --path packages/pro/src/collaboration/document/paragraph-text-follow-chain.ts
```

Start with the seven undo and placement tests. Run the full list before you submit a change.

```sh
tests=./packages/pro/src/collaboration/__tests__
bun test --timeout 120000 \
  "$tests"/document-undo-cross-paragraph-delete.test.ts \
  "$tests"/document-undo-inserted-paragraph.test.ts \
  "$tests"/document-undo-join-peer-typing.test.ts \
  "$tests"/document-undo-split-editors.test.ts \
  "$tests"/document-undo-split-incremental.test.ts \
  "$tests"/document-undone-letter-follows-its-neighbor.test.ts \
  "$tests"/paragraph-text-follow-chain.test.ts
```

None of these tests covers peer typing followed by two separate undos. The following sequence exposes a known failure. In a test, call `stopCapturing()` after each Enter, as in [the two-editor split test](../../../packages/pro/src/collaboration/__tests__/document-undo-split-editors.test.ts).

1. Start with `[AB][CD]`. Bob presses Enter twice after AB. Keep each Enter in a separate history step.
2. Alice types xy in the second new paragraph. Expect `[AB][][xy][CD]`.
3. Bob undoes once. Expect `[AB][xy][CD]`. He undoes again. Expect `[ABxy][CD]`.
4. Connect a third editor. Expect `[ABxy][CD]`. Bob redoes each step. Expect `[AB][xy][CD]`, then `[AB][][xy][CD]`.

Compare each live view with the expected text. Reopen each local DOCX and the room export separately. The second undo can give `[AB][CD]` on every reader. Agreement can hide this loss.

Repeat with Alice offline. Disconnect her after both breaks arrive, before she types xy. Before reconnecting, expect `[AB][][xy][CD]` for Alice and `[AB][CD]` for Bob after both undos. Exchange all updates. Expect `[ABxy][CD]` on both editors. Repeat step 4.

### Check a join from a change listener

For CC-51, disconnect two editors with `[Seed][Red][Blue][Tail]`. Alice types `!` after Seed. Bob joins Red and Blue from a `change` listener when Alice reconnects. Repeat with `paragraphsChange`.

Read Bob's editor as soon as delivery returns, before any promise resolves. Both editors must show `[Seed!][RedBlue][Tail]`. Compare a fresh session and both reopened DOCX files. Undo and redo the join. Type on both sides of the old break. Check that typing into RedBlue at offset 5 reaches the joined paragraph.

Run `bun test ./packages/pro/src/collaboration/__tests__/document-remote-listener-edits.test.ts`. Repeat with three joins in one listener. Count incremental reads and full rebuilds. An unchanged room can still leave one editor behind. Run CC-43 through CC-46 to check interrupted writes separately.

### Check peer typing during Undo recording

For CC-53, start with `[Seed][A][B][C][D][Tail]`. Alice types ! before Seed. Bob receives her update. A listener joins A with B and C with D. Deliver Carol's prefix K before the second join enters Bob's history. Undo must keep `K!Seed`. Redo must show it once.

Repeat with KK before A. Move the joined text again. Have Carol remove the first K, the second K, or both. Check that Bob's Undo respects each deletion. Also let Carol undo her deletion. Compare the three writers, a fresh session, and each reopened file. Compare identical letters by editing them separately.

Also prefix B with K. In one group, have Bob join A with B, C with D, and !Seed with AKB. Undo must give `[!Seed][A][KB][C][D][Tail]`. Repeat after Carol undoes K. Bob's Undo must keep B without K.

Run `bun test ./packages/pro/src/collaboration/__tests__/document-queued-text-history.test.ts`. Test a peer's join or split during the same callback separately. A move can copy an existing character. Treating every later insertion as new typing can duplicate that character.

### Check a listener during a join repair

For CC-55, both participants join Red and Blue while offline in `[Seed][Red][Blue][Tail]`. Use client IDs 5000 for Alice and 2000 for Bob. Alice undoes the join and adds `##` before Seed. Deliver Alice's state as one update. Bob's Yjs `update` listener finds and deletes Se. Expect `[##ed][RedBlue][Tail]`. Repeat with an intentional deletion of the prefix, then with an insert at the end.

Run `bun test ./packages/pro/src/collaboration/__tests__/document-remote-listener-edits.test.ts -t "an update listener"`. Check the selected text before editing and the writer's view when delivery returns. Compare a fresh reader and both reopened files after delivery, Undo, and Redo. The repair can queue another transaction without another packet.

For CC-57, start with `[Seed][Red][Blue][Green][Tail]`. Both participants join Green and Tail. Alice undoes her join, removes the second letter of Blue, and joins Bue and Green. Bob types abc before Seed from a `change` or `paragraphsChange` listener. Check for `[abcSeed][Red][BueGreenTail]` before typing X at offset 6. The first paragraph must become abcSeeXd.

Run `bun test ./packages/pro/src/collaboration/__tests__/document-remote-listener-edits.test.ts -t "repair"`. Repeat with both participants joining Blue and Green. Alice undoes the join and types `!` after Red. Bob splits Seed after See at the first change. His next change listener must see `[See][d]` before typing L at the start of d. Check for `[See][Ld][Red!][BlueGreen][Tail]` in both files.

Test overlapping remote updates separately. Another writer can still change the target before a second listener edits it.

### Check the last edit from a store listener

For CC-60, split A1 in `[A1][B2][C3][D4]`. When the store assigns shared IDs, join B2 and C3 from a listener. Then insert ! before B or delete B. The local view and saved document must show `!B2C3` or `2C3` when the split returns. A matching room alone can hide a stale file.

Run `bun test ./packages/pro/src/collaboration/__tests__/document-queued-realignment.test.ts ./packages/core/src/store/__tests__/canonical-primitive-publish.test.ts`. Check Undo, Redo, and typing at offset 1. Test edits during a remote update separately.

### Check edits before a peer update appears

For CC-65, start with `25 samples`. Let Alice prefix 1. In Bob's Yjs callback, try to delete the 2. If the editor still shows 25, expect `collaboration-session-not-ready` and no Undo entry. After delivery, find the 2 in 125. Delete it and check 15, 125, and 15 after the edit, Undo, and Redo.

Repeat with the prefix in a paragraph that Bob joined to A. Check the original paragraph as well as the visible one. An edit can follow moved text before the editor places it. Also restore the break between A and B before Bob joins CD to E. Find CD again after delivery. Check `[A][B][CDE]` and the unchanged following paragraphs.

Run `bun test ./packages/pro/src/collaboration/__tests__/document-unseen-peer-edits.test.ts`. Check the live views, a fresh reader, and reopened DOCX files. Keep the independent edit in [the queued history check](#check-peer-typing-during-undo-recording) working.

### Check a withdrawn word after a join

For CC-64, start with `[aa][bb][cc]`. Bob joins the first two paragraphs. Carol types K between the two b characters before she receives the join. Deliver both edits. Alice sees `[aabKb][cc]` and types ! after K. Carol undoes K before or after receiving !. Deliver both edits to Bob before he undoes his join.

Check `[aa][b!b][cc]`. Repeat with KQ and insert ! between the two letters. Redo Carol's typing and check `[aa][bK!Qb][cc]`. Repeat with two identical letters and a group that also joins the last paragraph. Check both client orders and reopen each saved file.

Run `bun test ./packages/pro/src/collaboration/__tests__/document-withdrawn-anchor.test.ts`. The control for explicit deletion checks where the word returns after recovery. Placement while that deletion stands remains open. Also check delivery after Undo, partial deletions, the start of a paragraph, and anchors beyond the reader's 16-character search.

### Check edits during attachment

For CC-56, detach Bob's port. Alice types `!` after Seed in `[Seed][Red][Blue][Tail]`. Attach Bob's port again. In the first change listener, have Alice insert `XY` before Red. Ask Bob's operation gate to delete the first two letters in each callback.

Both calls must return `collaboration-session-not-attached` before Bob commits anything. After attachment, find Re again and delete it. Expect `[Seed!][XYd][Blue][Tail]`. Undo and redo the deletion. Compare both editors, a fresh reader, and saved files.

Repeat with a listener that sends a new update on every refresh. Check that the session stops the loop, refuses edits, and preserves all delivered updates for a fresh reader.

### Check queued writes in an undo group

For CC-58, start two sessions with `[Seed][Red][Blue][Green][Tail]`. Bob types P before Seed. Alice types ! before Red. In a server session, open an undo group before receiving Alice's update. Type A before P in the update listener. After delivery, wait longer than the typing window. Type B before A, close the group, and type C before B.

Undo C, then undo the group. Check `[PSeed][!Red][Blue][Green][Tail]` in both sessions, a fresh session, and their reopened files. Redo the group and C. Repeat with separate groups that close inside a change listener. If a write interrupts delivery, verify that a later write can still start a separate step inside the open group.

Run the focused tests from the repository root.

```sh
bun test ./packages/pro/src/collaboration/__tests__/document-queued-undo-groups.test.ts
```

### Check a restored paragraph after combined updates

CC-66 starts with `[cc][dd][ee][ff]`. Alice joins `cc` and `dd`. Carol joins `ee` and `ff`, then joins that text to `dd`. Bob sees `[ccddeeff]` and types `X` between the two `e` letters. Carol undoes both joins before she sees Bob's edit.

1. Deliver all edits. Check that all letters remain in order across three paragraphs. The intended result is `[ccdd][eXe][ff]`. Readers can still place the text in the first paragraph at this step. Keep this placement check open.
2. Undo Bob's typing. Check `[ccdd][ee][ff]` for each participant who received that update.
3. Redo Bob's typing. Deliver Undo and Redo separately, then repeat with a single delivery. Both cases must give `[ccdd][eXe][ff]`. Compare each live view, a fresh reader, and each reopened DOCX. A room can still contain `ff` when an open editor omits it from the file.
4. Type `!` between the last two letters. Check `[ccdd][eXe][f!f]` in all views.

Run `bun test ./packages/pro/src/collaboration/__tests__/document-restored-text-view.test.ts ./packages/pro/src/collaboration/__tests__/paragraph-identity-index.test.ts`. Reverse Alice's and Carol's client order. Test both grouped and separate joins. When a restored copy changes which paragraph shows the text, refresh every overlapping holder. Keep consecutive character identities in one interval even when alternate letters come from Undo.

Check the cost of looking up a moved character. Run `bun test ./packages/pro/src/collaboration/__tests__/paragraph-text-reput.test.ts`. Compare the paragraph that shows each character with the target of the next edit. After indexing, check restore marks without reopening an unchanged paragraph. Test range reads and position lookups. Delete one of two moves inside a transaction. Read the other paragraph before the transaction ends. The next read must use the remaining copy's priority. Repeat the lookup without reading the holder again. For 2,048 alternating letters, check two positions near the end with a bounded number of index reads.

### Check an interrupted undo group

For CC-43, register a host listener on the receiving document before creating its session. Prepare six paragraphs with the text `Seed`, `A`, `B`, `C`, `D`, and `Tail`. Send an edit that puts `!` before `Seed`. In the receiving editor's change listener, join `A` with `B` and `C` with `D` in one group.

Throw after the first or second join reaches the room. Test both `beforeObserverCalls` and `afterTransaction`. Catch the exception and deliver the changes. Undo must leave `!Seed`, `AB`, `CD`, and `Tail` in both editors, a fresh session, and reopened files. Check that neither history command sends an update. When delivery completes, verify that Undo and Redo affect only a later edit.

Repeat with an `afterTransaction` listener registered after the session. If delivery completes, Undo must still work. Also throw from an earlier `afterAllTransactions` listener. When Yjs finishes cleanup and records both joins, verify the complete group after the next microtask.

Interrupt Undo or Redo with an `afterTransaction` listener. Register the listener before and after the session in separate runs. Then replace one paragraph's text in a separate group. Undo once. Require the original text. Redo once. Require the replacement. Repeat with a join. Check the author, the peer, a fresh reader, and their reopened files.

Throw from `update`, `updateV2`, or `afterTransactionCleanup`. These errors can prevent the session from confirming delivery. Compare the encoded state before and after the blocked commands. Missing update events alone cannot prove that the room stayed unchanged. After the next microtask, check the local view and the session error. Check that a fresh session can read the full text. Repeat the provider error during remote delivery, Undo, and Redo. Stop an incoming update in an earlier `beforeAllTransactions` listener. Undo must not join the open transaction.

For CC-44, interrupt a single local edit with `beforeAllTransactions` or `beforeTransaction`. Register the host listener before and after the session in separate runs. Save the local draft. The draft must contain the edit. A new participant must see the previous room state. Reconnecting the transport must keep the error and the local draft.

For CC-45, read `canUndo()` and `canRedo()` from the `update` listener without an interruption. Compare the results after typing, Undo, and Redo. Run the commands after delivery.

For CC-46, start with `Tail`. Type `Z` at the end, delete `Ta`, or replace the word with `NEW`. Run each edit separately. Interrupt the first or second write during Undo and Redo. Register each listener before and after the session in separate runs. Compare both editors, a fresh reader, and reopened files. If delivery completes, type `!` at the end. Check the insertion position.

Stop the second write of Redo from `beforeTransaction` or `beforeAllTransactions`. Also stop delivery from `update`. Require `NEW` in the saved file and full state. The session must report an error. Join with a fresh document and continue editing.

For CC-47 through CC-50, interrupt the writes that follow the first history change. Keep the original exception. Check the next history step separately.

- Delete a text box or note. Interrupt the second write of Undo. Type `XY` there from another editor. Redo must leave the room unchanged.
- Undo a cell merge. Interrupt write two or three. Delete the table from the other editor. Redo must wait for the table.
- Undo a comment with the same interruptions. Check the comment and all three markers together. Redo must restore them together.
- Format a selected cell. Interrupt the first write of Undo. Check the selection after Redo. Also request Undo inside an update listener. The editor must keep the step without reporting a peer edit.

```sh
bun test ./packages/pro/src/collaboration/__tests__/document-remote-window-journals.test.ts
bun test ./packages/pro/src/collaboration/__tests__/document-restored-content-redo.test.ts
bun test ./packages/pro/src/collaboration/__tests__/document-table-merge-split.test.ts
bun test ./packages/pro/src/collaboration/__tests__/document-comments.test.ts
bun test ./packages/pro/src/collaboration/__tests__/document-cell-selection-undo.test.ts
```

### Check a restored text box or note

1. Delete a text box, footnote reference, or endnote reference. Undo the deletion.
2. Have a peer type in the restored content. Deliver that edit before redo.
3. Check that redo returns `false` and writes nothing. Verify the text on both editors and a fresh participant.
4. Save and reopen each DOCX file. Check the text in its original text box or note.
5. Have the peer undo the typing. Repeat the deletion with redo. Undo again and restore the peer's typing.

Repeat with typing that arrives before undo. Also group the deletion with a cell merge. Replace a letter with the same letter in two edits. The replacement must survive. As a control, type outside the restored content. That edit must allow redo.

Delete a table, row, or block control that contains a text box. Undo and type in that box from another editor. Repeat the checks above.

In one group, delete two letters, change an equation, and remove the text box or note. Undo must restore the original text and equation. Redo must work until another participant changes the equation text. Check the equation after the refusal and after the participant undoes the change.

```sh
bun test ./packages/pro/src/collaboration/__tests__/document-restored-content-redo.test.ts
```

The client that repeats the deletion needs this check. Earlier clients can still remove received text. An edit that arrives after redo needs a separate check.

### Redo a replacement that removed a part

1. Open a document with a header, a footer, footnotes, and endnotes in two editors.
2. Replace it with a document without those parts. Undo the replacement.
3. Type in a restored footnote from the other editor and deliver the edit.
4. Check that redo stays unavailable. Try the command and check both editors for the text.
5. Undo the typing. Redo the replacement and check both editors again.

Repeat with an endnote, a header, and a footer. Also repeat without typing to check that the original replacement remains possible. After the first check, type in the body and verify that the editor skips the unchanged notes. Change the note itself and verify that redo checks it again.

Check two ways to recover content before the replacement. Insert the first footnote in each editor while disconnected, then reconnect. Check both notes, including the one that the stored root omits. In a header, remove a content control and keep its text. At the same time, add a paragraph inside that control from the other editor. After undoing the replacement, type in the recovered paragraph. Save and reopen each document after the refused redo. Check that the text appears once.

This check covers typing in a part that the replacement removed. A paragraph break alone and changes within retained parts, including the main document, need separate checks.

```sh
bun test ./packages/pro/src/collaboration/__tests__/document-paragraph-changes-editors.test.ts -t 'replacement|restored note'
```

### Repeat an edit to a shared note

1. Open a document with two references to the same footnote. Delete one reference and undo the deletion.
2. In another editor, convert the footnote to an endnote and type `Review` at the start of its text.
3. Redo the deletion in the first editor. Check that the remaining reference opens the edited endnote.
4. Compare both editors, a fresh session, and the saved and reopened documents.

Also move two references to different paragraphs during a document replacement. Delete one and replace the document again. Deliver only the author's updates. An update from the other editor can refresh the author's view and hide a stale reference. Check the remaining reference before the second replacement. Check both links after it, including after undo and redo.

Also replace a document after converting a footnote and deleting a different endnote. Undo and redo the replacement twice. Check that each reference still opens the right text. Repeat with a single step that changes one reference number and converts the new target.

```sh
bun test ./packages/pro/src/collaboration/__tests__/document-restored-note-targets.test.ts
```

### Redo a cell merge after a deletion

1. Put text in each cell of a row. Merge the first two cells. Undo the merge.
2. Let a peer type in the second cell and delete the first column.
3. Try to redo the merge. The second cell must keep the typed text.
4. Restore the column with the peer's undo. Retry the merge. The merged cell must contain both paragraphs.

If the peer deletes the second column instead, the text must stay deleted. Check both rows and columns, the whole table, and a deletion outside the merge. Also undo insertion of the destination row or column. Only the step that created a missing cell can restore it. A blocked redo must leave the entire group and the shared document unchanged. Check each live view, a fresh session, and the reopened DOCX.

```sh
bun test ./packages/pro/src/collaboration/__tests__/document-table-merge-split.test.ts
```

This check covers moves between cells and deletions that the client received before redo. Test deletions in transit and competing merges separately.

### Redo a merge that omitted a blank paragraph

1. Merge a filled cell and a blank cell. Undo the merge.
2. Let another participant type XY in the restored blank cell. Deliver the edit before redo.
3. Check both participants, a fresh session, and the reopened DOCX. Redo must leave XY visible. A refusal must leave the history step and the entire shared document unchanged.
4. Undo the typing. Retry the merge, undo it again, and restore the typing. Require the same protection.

Repeat across columns and down rows. Swap the blank cell. Also deliver concurrent typing before undo and check the text that undo restores. A vertical continuation can keep a paragraph in the XML but hide it from readers.

Distinguish the paragraphs the merge omits from the ones it retains. Two blank cells keep the first paragraph. Typing there must allow redo. An explicit column deletion in the same transaction still removes its column. If a group clears text before merging, redo may repeat that deletion. Use two transactions to replace a letter with the same letter. The replacement has a different identity and must survive.

Repeat the check after the group deletes a paragraph or a nested table before the merge. Undo the group and type into the restored block in the omitted cell. Redo must keep that edit. Undo the typing and retry.

Check a group that joins paragraphs and clears the cell before merging. Include tabs, breaks, a hyperlink, and an empty paragraph. A superseded edit above a vertical merge must not bypass the check. Detach the editor, deliver a peer edit, and check the session before attaching again.

```sh
bun test ./packages/pro/src/collaboration/__tests__/document-blank-cell-history.test.ts
bun test ./packages/pro/src/collaboration/__tests__/document-omitted-block-redo.test.ts
bun test ./packages/pro/src/collaboration/__tests__/document-table-merge-split.test.ts -t 'redo a merge that omitted'
```

The participant who redoes the merge checks local history. Earlier clients and updates in transit need separate checks.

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
