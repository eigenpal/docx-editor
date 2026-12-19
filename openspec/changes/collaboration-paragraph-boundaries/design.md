# Paragraph boundary design

## Decision

Separate the order of text from the visibility of paragraph breaks. A join removes a break from view. It does not give a new identity to the text on its right. A split creates a boundary at the selected position. Each writer records the operation it performed before the store removes or replaces any nodes.

Keep the [tree store](../../../packages/core/src/store/store/tree-store.ts) authoritative for each document revision. Yjs carries the changes. The collaboration reader constructs ordinary paragraphs in the tree. The editor, automation, and DOCX serializer continue to use that tree.

## First decision about storage

Run the same commands in separate, disposable rooms. Never let two experimental writers update a production room.

1. **Existing storage.** Start with [logical character identities](../../../packages/pro/src/collaboration/document/paragraph-text-identity.ts) and explicit join effects. Try to preserve each side with writes that released readers already understand. Trace a late insertion through the [writer](../../../packages/pro/src/collaboration/document/paragraph-text-apply.ts) and [reader](../../../packages/pro/src/collaboration/document/paragraph-text-follow.ts). Record the first point where the original position becomes ambiguous.
2. **Retained breaks.** Compare an ordered sequence of text, inline references, and break identities within one editable container. Insert a break on split. Hide it on join. Keep both text spans in place. Each join names a break and a distinct operation. Undo withdraws only that operation. The break becomes visible when no active join remains.
3. **Choose using evidence.** Prefer compatible writes when they meet all requirements. If a released reader cannot represent a required outcome, record the smallest failing history and both readers' results. Evaluate a change to the reader separately from a change to storage. If neither candidate passes, retain the existing format and keep the failing test.

The [plain text experiment](../collaboration-conflict-checks/paragraph-boundaries.md) establishes feasibility for selected cases. It scans the sequence and omits rich document content. It cannot serve as the production reader. A retained break alone also restores previously edited text to the wrong paragraph on undo.

## Record the operation at its source

| Operation | Information the writer needs | Result |
| --- | --- | --- |
| Join | Break identity, ordered source paragraphs, survivor, and operation identity | Hide the named break. Preserve late arrivals on their original sides. |
| Split | New break identity, neighboring logical positions, side, and resulting paragraph identities | Partition the ordered content at the selected position. |
| Delete text | Logical spans the command removed | Delete those spans. Preserve concurrent insertions outside that deletion. |
| Clear or replace a cell | Replacement intent and removed paragraph identities | Apply the cell replacement rule. Do not forward typing from a removed paragraph. |
| Move | Source interval, destination, and operation identity | Transfer ownership once. A paste creates independent content. |
| Review decision | Revision identities, resolved operation, survivor, and property effects | Apply the corresponding join, deletion, or replacement exactly once. |

Capture these facts in the existing transaction and [primitive journal](../../../packages/core/src/collaboration/primitive-journal.ts). Keep local evidence separate from facts that every reader must reconstruct after restart. A local cache cannot supply facts missing from the room. For a command with multiple breaks, capture an ordered list before applying the first removal. Validate the complete operation before publishing it. Never publish only its supported prefix.

## Resolve position and history together

1. Give original breaks deterministic identities within the room generation. Give inserted breaks unique operation identities. Preserve those identities across moves and redo. Distinguish adjacent empty paragraphs without consulting nearby text.
2. Resolve a delayed insertion from the writer's logical neighbors and side of the break. An insert after `0` on the left precedes an insert in the original right paragraph. Use the existing concurrent insertion order only for edits at the same logical gap. Preserve the original position when an adjacent character disappears.
3. At a hidden break, keep the side of a caret that predates the join. A later edit uses the visible neighbors and the command's selection direction. Record the resolved position once. A receiving editor must not derive it from its own caret.
4. Represent observed text as compact ranges of logical identities per edit. Split ranges at unseen identities. A pair of visible offsets cannot describe gaps in an author's knowledge. Distinguish identities that share the same visible value. Reuse an observation across redo. Undo withdraws only that edit's observation.
5. Produce one ordered set of visible spans, their paragraph owners, and mappings in both directions. Each visible text identity has one owner. A removed identity has an explicit reason. Missing or contradictory ownership must stop publication and report a recoverable error.

For example, Alice types XY in the right paragraph. Bob joins it into A. Alice sees AXY and inserts ! between X and Y. Carol's Z remains offline. Bob's undo must yield `[AX!Y][Z]` after delivery. Alice's edit keeps the observed text with A. A single offset cannot express this result when Z sorts before X. A raw Yjs item ID also fails when Alice undoes and redoes !. See the [three-participant histories](../collaboration-conflict-checks/paragraph-boundaries.md#test-logical-identity-across-restoration).

## Keep document semantics separate

Use one placement rule for [regular edits](../../../packages/core/src/store/store/tree-op-apply.ts) and [tracked decisions](../../../packages/core/src/store/store/revision-paragraph-merge.ts). Backspace can retain the first paragraph's properties and transfer the section mark. Rejecting a suggested break can retain the first identity and the last paragraph's properties. Check identity, formatting, list state, section marks, revision authorship, and inline references independently.

Start with consecutive sibling paragraphs in the body. Partition at story, table, cell, and structural wrapper boundaries. Exercise section transfers through the store before enabling them. Do not flatten containers or silently change existing command support. Test headers, footers, notes, and cells in separate containers before rollout. Moving content out of a deleted container requires an explicit move rule and separate conflict cases.

ECMA-376 defines the following structures. The editor defines concurrent placement.

| Elements | Schema types in order | ECMA-376 subclauses in order |
| --- | --- | --- |
| `w:p`, `w:pPr` | CT_P, CT_PPr | Part 1, 17.3.1.22 and 17.3.1.26 |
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

Follow the [compatibility policy](../../../docs/architecture/collaboration-compatibility.md). A released writer's existing error alone does not require migration. Different meanings for the same shared state require a format decision and coordinated upgrade. Batch incompatible changes on `collaboration-format-next` under the normal 30-day policy. Keep one active writer per room. Retire obsolete placement rules only after all supported paths pass. Keep the earlier reader available for recovery. A prior export cannot restore text it omitted.
