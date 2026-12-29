# Paragraph boundary design

## Decision

Separate the order of text from the visibility of paragraph breaks. A join hides a break and preserves the identity of its text. A split restores a unique hidden boundary at the selected gap or creates a distinct one. Each writer records its operation before the store removes or replaces any nodes.

Keep the [tree store](../../../packages/core/src/store/store/tree-store.ts) authoritative for each document revision. Yjs carries the changes. The collaboration reader constructs ordinary paragraphs in the tree. The editor, automation, and DOCX serializer continue to use that tree.

## Account for each edit

Within a room generation, identify an insertion by its creation operation and original UTF-16 interval. Each break keeps its identity, even when both sides are empty. A physical copy can change during undo. The original owner and order must remain recoverable.

| Stage | What the implementation must prove |
| --- | --- |
| Store transaction | Capture the command, affected container, ordered cuts, and actual deletion targets before a destructive edit. Refuse an unsupported compound operation before writing any part of it. |
| Journal and writer | Account for every accepted insertion. Each identity has one visible position or an operation that explains its absence. A join or a change of formatting cannot explain a deletion. |
| Placement | Resolve both sides and the order within each side. Only insertions at the same logical gap can use an actor tie. Use one result for the tree, selection, presence, and export. |
| History | Undo withdraws one contribution. If two authors delete the same character, the first undo must leave the other deletion active. |
| Invalidation | Recheck both the former and current owners after a move, including metadata-only changes. Compare the incremental result with a fresh read of saved state. |
| Storage | Check for pending insertions and deletions before retiring a generation. Keep the last complete export while missing updates can still arrive. |

Distinguish a local character from one that has moved, one deliberately deleted, and one awaiting a missing update. Stop after a positive local match. A failed search for a different owner cannot prove that the character was deleted. On conflicting evidence or exhausted limits, retain the last valid revision and report the unresolved edit.

For example, both copies of X in `[LX][XR]` have the same spelling. Losing one and duplicating the other preserves the displayed text. Delete each original X in separate runs. Require the other original X to survive. Check identities in the room and check the content and structure after reopening each DOCX.

## First decision about storage

Run the same commands in separate, disposable rooms. Never let two experimental writers update a production room.

1. **Existing storage.** Start with [logical character identities](../../../packages/pro/src/collaboration/document/paragraph-text-identity.ts) and explicit join effects. Try to preserve each side with writes that released readers already understand. Trace a late insertion through the [writer](../../../packages/pro/src/collaboration/document/paragraph-text-apply.ts) and [reader](../../../packages/pro/src/collaboration/document/paragraph-text-follow.ts). Record the first point where the original position becomes ambiguous.
2. **Retained breaks.** Compare an ordered sequence of text, inline references, and break identities within one editable container. Keep both text spans in place. Each join names a break and a distinct operation. Undo withdraws only that operation. A break remains visible when no effective join hides it. Apply the split rule below.
3. **Choose using evidence.** Prefer compatible writes when they meet all requirements. If a released reader cannot represent a required outcome, record the smallest failing history and both readers' results. Evaluate a change to the reader separately from a change to storage. If neither candidate passes, retain the existing format and keep the failing test.

The [plain text experiment](../collaboration-conflict-checks/paragraph-boundaries.md) establishes feasibility for selected cases. It scans the sequence and omits rich document content. It cannot serve as the production reader. The retained model tests the proposed undo rule against edits made before and after delivery.

### First compatibility trial

Can a writer keep copied X after a concurrent 9 on released readers? Use PB-01 with original and recently received text. Pin the released packages from the release catalog. Run both client ID orders and each delivery order. Keep the commands identical. Compare both readers on each room and reopen their exports.

| Join writer | Typist    | Required compatible result                                          |
| ----------- | --------- | ------------------------------------------------------------------- |
| Released    | Released  | Record the released result for each schedule, including any defect. |
| Released    | Candidate | Match the corresponding released control on both readers.           |
| Candidate   | Released  | Both readers show `[A09X!][D]`.                                     |
| Candidate   | Candidate | Both readers show `[A09X!][D]`.                                     |

Use the same comparison for undo, redo, and a subsequent edit. A main checkout cannot substitute for released packages. If only a changed reader can correct the order, classify the change under the compatibility policy. An incompatible combination must refuse before applying any update.

## Record the operation at its source

| Operation | Information the writer needs | Result |
| --- | --- | --- |
| Join | Break identity, ordered source paragraphs, survivor, and operation identity | Hide the named break. Preserve late arrivals on their original sides. |
| Split | New or restored break identity, observed joins, logical neighbors, side, and resulting paragraph identities | Divide the ordered content at the selected position. |
| Delete text | Logical spans the command removed | Delete those spans. Preserve concurrent insertions outside that deletion. |
| Clear or replace a cell | Replacement intent and removed paragraph identities | Apply the cell replacement rule. Do not forward typing from a removed paragraph. |
| Move | Source interval, destination, and operation identity | Transfer ownership once. A paste creates independent content. |
| Review decision | Revision identities, resolved operation, survivor, and property effects | Apply the corresponding join, deletion, or replacement exactly once. |

Capture these facts in the existing transaction and [primitive journal](../../../packages/core/src/collaboration/primitive-journal.ts). Keep local evidence separate from facts that every reader must reconstruct after restart. A local cache cannot supply facts missing from the room. For a command with multiple breaks, capture an ordered list before applying the first removal. Validate the complete operation before publishing it. Never publish only its supported prefix.

## Resolve position and history together

1. Give original breaks deterministic identities within the room generation. Give inserted breaks unique operation identities. Preserve those identities across moves and redo. Distinguish adjacent empty paragraphs without consulting nearby text.
2. Resolve a delayed insertion from the writer's logical neighbors and side of the break. An insert after `0` on the left precedes an insert in the original right paragraph. Use the existing concurrent insertion order only for edits at the same logical gap. Preserve the original position when an adjacent character disappears.
3. At a hidden break, keep the side of a caret that predates the join. A later edit uses the visible neighbors and the command's selection direction. Record the resolved position once. A receiving editor must not derive it from its own caret.
4. Preserve the original side of each span and its continuations. Apply deletion and explicit moves by logical identity. A join alone never transfers permanent ownership. Do not copy a paragraph merely because an author formats it.
5. Produce one ordered set of visible spans, their paragraph owners, and mappings in both directions. Each visible text identity has one owner. A removed identity has an explicit reason. Missing or contradictory ownership must stop publication and report a recoverable error.

### Which edits keep text after undo

Undo restores the break. It leaves concurrent work intact on the side where it belongs. Use the same rule for original text, text received before the join, and text received afterwards. Only an explicit move can change that ownership. An insertion inside a span or immediately after its last character continues that span. A deletion consumes only the selected identities. A format change follows its targets. A replacement applies the deletion rule first, then the insertion rule at the resolved gap.

At the exact gap between the sides, respect the side of a caret placed before the join. A fresh collapsed caret there defaults to the left. Record the author's resolved side in the operation. For `[A][XY]` joined as `[AXY]`, typing q after A leaves `[Aq][XY]` on undo. Typing after X leaves `[A][XqY]`. In both cases the later edit remains next to its original neighbor.

Alice inserts ! between X and Y. Carol's Z remains offline. Bob's undo restores `[A][X!YZ]` or `[A][ZX!Y]` in the original concurrent order. Alice can undo and redo ! without changing its side. See the [three-participant histories](../collaboration-conflict-checks/paragraph-boundaries.md#test-logical-identity-across-restoration).

We also tested keeping received text on the left after any edit or only after an edit inside that text. Both approaches give different results for the same visible edit depending on delivery. They also need a record of what each edit observed. The proposed rule avoids that dependency. The [staged repair](../collaboration-conflict-checks/paragraph-boundaries.md#which-edits-affect-ownership) uses different undo behavior. Check the [promotion conditions](#before-promotion) before shipping that behavior.

### Restoring a break

Restore a unique hidden break at the selected gap. The start and end of a paragraph also identify gaps. For `[A][]` joined as `[A]`, Enter after A restores `[A][]`. For `[][B]`, Enter before B restores `[][B]`. Enter in the result of joining `[][]` restores two empty paragraphs. Record the observed join contributions suppressed by this split. Undo withdraws only the split's suppression. Redo restores the same suppression. A later distinct join can still hide that break. Two independent joins still need two withdrawals unless an explicit split overrides them.

For PB-05, Alice splits `[AB]` at the original break. Bob's undo and redo must both leave `[A][B]`. If Alice undoes the split while Bob's join remains withdrawn, both paragraphs stay visible. If Bob has redone the join, her undo exposes `[AB]`. A second Enter at a visible break creates a distinct empty paragraph. Several hidden breaks at one visible offset require the recorded logical position and side. Never merge them by visible offset alone.

Enter restores only the logical break identity and text placement. The [store's split](../../../packages/core/src/store/store/tree-op-apply.ts) supplies paragraph identities and properties. The [mark rule](../../../packages/core/src/store/store/tree-op-split-mark.ts) keeps the original section break and mark revisions on the last piece. For centered A and end-aligned B, Backspace gives centered AB. Enter between A and B gives two centered paragraphs. A remote reader must not restore B's former alignment. Verify this in [task 2.5](tasks.md#2-establish-the-placement-contract).

### Concurrent ties

Only insertions at the same logical gap can use a tie rule. The two permitted prefixes are `Ax!` and `A!x`. PB-09 permits `XYZ` and `ZXY`. PB-07 and PB-08 permit `X!YZ` and `ZX!Y`. Require one consistent choice for the same identities across all deliveries, undo, redo, and readers. A compatible change must keep the released order. A different format can define another deterministic order. PB-01 places text on distinct sides and permits only one result from a candidate join.

## Keep document semantics separate

Use one placement rule for [regular edits](../../../packages/core/src/store/store/tree-op-apply.ts) and [tracked decisions](../../../packages/core/src/store/store/revision-paragraph-merge.ts). Backspace can retain the first paragraph's properties and transfer the section mark. Rejecting a suggested break can retain the first identity and the last paragraph's properties. Check identity, formatting, list state, section marks, revision authorship, and inline references independently.

Start with consecutive sibling paragraphs in the body. Partition at story, table, cell, and structural wrapper boundaries. Exercise section transfers through the store before enabling them. Do not flatten containers or silently change existing command support. Test headers, footers, notes, and cells in separate containers before rollout. Moving content out of a deleted container requires an explicit move rule and separate conflict cases.

ECMA-376 defines the following structures. The editor defines concurrent placement.

| Elements | Schema types in order | ECMA-376 subclauses in order |
| --- | --- | --- |
| `w:p`, `w:pPr` | CT_P, CT_PPr | Part 1, 17.3.1.22 and 17.3.1.26 |
| `w:jc`, its `w:val` | CT_Jc, ST_Jc | Part 1, 17.3.1.13 and 17.18.44 |
| `w:numPr`, `w:sectPr` | CT_NumPr, CT_SectPr | Part 1, 17.3.1.19 and 17.6.18 |
| `w:r`, `w:rPr` | CT_R, CT_RPr | Part 1, 17.3.2.25 and 17.3.2.28 |
| `w:t`, `w:b` | CT_Text, CT_OnOff | Part 1, 17.3.3.31 and 17.3.2.1 |
| Paragraph marks `w:ins`, `w:del` | CT_TrackChange for both | Part 1, 17.13.5.20 and 17.13.5.15 |
| `w:drawing` | CT_Drawing | Part 1, 17.3.3.9 |
| `w:bookmarkStart`, `w:bookmarkEnd` | CT_Bookmark, CT_MarkupRange | Part 1, 17.13.6.2 and 17.13.6.1 |
| `w:tbl`, `w:tc` | CT_Tbl, CT_Tc | Part 1, 17.4.37 and 17.4.65 |

## Detect the next failure before release

Start each regression with a short command sequence and independently specified results. Vary one condition at a time. Compare original and recently received text, different client IDs, and deliveries before and after each command. Stop a replay when a command's starting state differs from its expected state.

For generated cases, record the text identities each operation inserts, moves, hides, restores, or deliberately removes. Check the original order within each source and the order across each removed break. Check identities before export, because DOCX does not preserve the room's identities. Compare canonical structure and reopened content separately.

An agent changing a writer, reader, or history rule runs the [discovery command](../collaboration-conflict-checks/design.md#try-the-local-pilot). The report lists affected contracts and tests. Require each production fix to explain the violated rule and add a reduced replay. Apply the [same failure policy](../collaboration-conflict-checks/design.md#local-and-ci-results) locally and in CI.

## Use one reader and bound its work

The [session](../../../packages/pro/src/collaboration/document-session.ts), [fresh reader](../../../packages/pro/src/collaboration/document-read.ts), and [selection mapping](../../../packages/pro/src/collaboration/document/selection-anchors.ts) must consume the same placement rules. Map paragraph IDs and UTF-16 offsets to logical positions and back. Test both endpoints of forward and backward selections. A remote cursor must never change ownership.

Index visible lengths and break counts by range. Keep reverse references from an identity to affected ranges. Invalidate both the former and current owners on a metadata change. Construct reverse references once during cold load. Recompute each affected destination once per transaction. A local keystroke must not scan unrelated stories, all removed paragraphs, or the full edit history.

Compare both implementations under the [collaboration budgets](../full-document-yjs-collaboration/collaboration-budgets.md). Measure first load, a join, a split, an unrelated keystroke, history, and reconnect separately. Count reads, allocations, invalidated ranges, update bytes, and retained state after repeated cycles. On maintained hardware, verify input to visible result below 200 ms and all stricter existing limits. Reject quadratic growth when doubling the number of joins or undo operations.

## Recovery and retirement

Validate identities, bounds, ancestry, and references before using shared data. Distinguish a missing update dependency from a permanently invalid reference. Use bounded pending work. On failure preserve the last valid document and the original room for recovery. Never substitute the paragraph end or discard an unresolved edit.

Retain identities while offline updates or undo can still reference them. Retire history only at a coordinated [generation change](../../../packages/pro/src/collaboration/room-generation.ts). Refuse stale generations before applying updates. Provide recovery for unsent edits. Test backup, interrupted migration, and recovery after edits in the new generation. Never restore an old snapshot over newer accepted edits.

Follow the [compatibility policy](../../../docs/architecture/collaboration-compatibility.md). A released writer's existing error alone does not require migration. Different meanings for the same shared state require a format decision and coordinated upgrade. Batch incompatible changes on `collaboration-format-next` under the normal 30-day policy. Keep one writer format per room generation. Retire obsolete placement rules only after all supported paths pass. Keep the earlier reader available for recovery. A prior export cannot restore text it omitted.

## Before promotion

[PR #2958](https://github.com/eigenpal/docx-editor/pull/2958) staged repair version 7 in format `1.6.7.2`. Format `1.7.7.2` includes this repair and the compressed starting document in one upgrade. Editing the incoming span could keep the entire paragraph on the left after undo. The repair preserves the source of each character for a single complete incoming span. Undo restores those edits with the right paragraph. Structural edits and multiple incoming spans still require separate checks.

Replay PB-07, PB-08, and PB-10 through PB-12 before promotion. Verify each participant, a fresh reader, and the reopened DOCX. Check PB-27 for offline typing and PB-28 for adjacent joins. Run the full comparison and the published package checks. Review remaining differences under the [exception procedure](../collaboration-conflict-checks/design.md#review-a-changed-failure). A recorded difference never grants release approval.

Once a format ships, treat any change to how readers interpret the same state as incompatible. Do not silently change the meaning of repair version 7. Use the next eligible batch if another migration becomes necessary.
