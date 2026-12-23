## ADDED Requirements

### Requirement: Preserve the original sides of a paragraph break

The collaboration layer SHALL preserve every accepted insertion exactly once unless a specified operation removes it. A candidate join writer SHALL preserve both sides in order for every delivery and client ID order. An empty paragraph SHALL retain a position without requiring a neighboring character. PB-23 specifies the controls for older writers.

#### Scenario: PB-01 Both paragraphs contain text

- **GIVEN** either the seed or a received update supplies `[A0][X][D]`
- **WHEN** Alice appends 9 and ! to the respective paragraphs and Bob joins them with the candidate writer
- **THEN** both client orders produce `[A09X!][D]`
- **AND** Bob's undo restores `[A09][X!][D]` and redo restores `[A09X!][D]`
- **AND** in a separate run Alice inserts m immediately after X in the joined paragraph
- **AND** Bob receives that edit and undoes the join to restore `[A09][Xm!][D]`
- **AND** redo gives `[A09Xm!][D]` and another undo restores both sides for further edits
- **AND** if Alice instead types Z at the start, undo restores `[ZA09][X!][D]`

#### Scenario: PB-02 A third break disappears after partial delivery

- **GIVEN** four paragraphs `[A][][][]`
- **WHEN** Alice types 1 after A and 2 in the third paragraph while Bob removes the first two breaks
- **AND** Bob receives those edits before removing the last break
- **THEN** he sees `[A12][]` followed by `[A12]`
- **AND** delayed X in the original second paragraph and Z in the fourth produce `[A1X2Z]`
- **AND** with an empty first paragraph, the same deliveries give `[12][]`, `[12]`, and `[1X2Z]`

#### Scenario: PB-03 The author splits before an update arrives

- **GIVEN** Alice types 12 after A in `[A][][DE]` and x in the empty paragraph
- **WHEN** Bob joins the first two paragraphs, receives only 12, and splits between 1 and 2
- **THEN** receiving x produces `[A1][2x][DE]`
- **AND** a later 3 following the original 2 produces `[A1][23x][DE]`
- **AND** if Bob joins DE before receiving 12, the result is `[A1][2xDE]` or `[A1][23xDE]`
- **AND** a shorter final paragraph `[D]` gives the same results without E
- **AND** with an empty first paragraph, the first result paragraph is `[1]`. The other paragraphs stay the same

#### Scenario: PB-04 Equal text loses its neighbor

- **GIVEN** Alice appends X after L and Bob inserts X before R in `[L][R]`
- **WHEN** Carol receives both edits, deletes L, and joins the paragraphs
- **THEN** `[XXR]` contains Alice's X before Bob's X
- **AND** deleting the first X leaves Bob's `[XR]` and deleting the second instead leaves Alice's `[XR]`
- **AND** undo by the author of the deleted X leaves `[XR]` on each reader
- **AND** undo by the other author then leaves `[R]` on each reader and in each reopened DOCX

#### Scenario: PB-05 Another author splits at the joined break

- **GIVEN** Bob joins `[A][B]` and Alice receives `[AB]`
- **WHEN** Alice splits between A and B and Bob receives `[A][B]`
- **THEN** Bob's undo and redo both leave `[A][B]`
- **AND** if Bob has undone his join, Alice's undo leaves `[A][B]` visible
- **AND** Alice's undo after Bob's redo restores `[AB]` and her redo restores `[A][B]`
- **AND** the same sequence with `[A][]`, `[][B]`, or `[][]` restores exactly the original two paragraphs
- **AND** Enter uses the store's split properties even when the original `w:pPr` values differ
- **AND** joining centered A with end-aligned B, then splitting, gives two centered paragraphs on all readers
- **GIVEN** Alice joins `[AB][CD]` and Bob splits after B
- **WHEN** Bob undoes his split and Alice undoes her join
- **THEN** the results are `[ABCD]` and `[AB][CD]`
- **WHEN** Alice redoes her join and Bob redoes his split
- **THEN** the results are `[ABCD]` and `[AB][CD]`

### Requirement: Restore only the effect of the selected operation

Undo SHALL withdraw only the selected participant's contribution. Restoring a break SHALL return each span to its original side with subsequent edits and formatting intact. The result SHALL be independent of whether the join writer saw the span before joining. Explicit moves and deletions still apply. Redo SHALL preserve logical identities across changes of physical storage identity.

#### Scenario: PB-06 Two participants remove the same break

- **GIVEN** Alice and Bob independently join `[A][B][D]` and both receive `[AB][D]`
- **WHEN** Alice undoes her join
- **THEN** Bob's join keeps `[AB][D]` visible
- **AND** Bob's undo restores `[A][B][D]` with no duplicate text

#### Scenario: PB-07 An author restores an edit before another author restores the break

- **GIVEN** Alice types XY in the empty paragraph of `[A][]` and Bob joins it into A
- **AND** Alice sees AXY, inserts ! between X and Y, then undoes and redoes !
- **WHEN** Bob undoes his join and Carol delivers an unseen Z from the original right paragraph
- **THEN** both delivery orders produce `[A][X!YZ]` or `[A][ZX!Y]` with the same ordering for fixed identities
- **AND** subsequent typing on either side stays in the selected paragraph

#### Scenario: PB-08 An author withdraws the second edit

- **GIVEN** Alice edits `[AXY]` to `[AX!Y]` and then `[AX!?Y]` while Carol's Z remains unseen
- **WHEN** Alice undoes only `?` before Bob restores the break after A
- **THEN** the result after delivery is `[A][X!YZ]` or `[A][ZX!Y]` according to the original concurrent order

#### Scenario: PB-09 An author withdraws both edits

- **GIVEN** Alice edits the joined XY in `[AXY]` twice while Carol's Z remains unseen
- **WHEN** Alice undoes both edits before Bob restores the break after A
- **THEN** the result is `[A][XYZ]` or `[A][ZXY]` according to the original concurrent order

#### Scenario: PB-10 A third author edits before the right span

- **GIVEN** Bob joins `[A][]` before receiving Alice's XY in the empty paragraph and Carol receives `[AXY]`
- **WHEN** Carol types q before A or between A and X with left affinity and Bob receives her edit
- **THEN** Bob's undo yields `[qA][XY]` or `[Aq][XY]` respectively
- **AND** Bob's redo yields `[qAXY]` or `[AqXY]` respectively

#### Scenario: PB-11 A third author continues the right span

- **GIVEN** Bob joins `[A][]` before receiving Alice's XY in the empty paragraph and Carol receives `[AXY]`
- **WHEN** Carol types q between X and Y or after Y and Bob receives her edit
- **THEN** Bob's undo yields `[A][XqY]` or `[A][XYq]` respectively
- **AND** Bob's redo yields `[AXqY]` or `[AXYq]` respectively

#### Scenario: PB-12 A deletion or formatting change affects only X

- **GIVEN** Bob joins `[A][]` before receiving Alice's XY in the empty paragraph and Carol receives `[AXY]`
- **WHEN** Carol deletes X or makes only X bold and Bob receives her edit
- **THEN** Bob's undo yields `[A][Y]` or `[A][XY]` with only X bold respectively
- **AND** Bob's redo yields `[AY]` or `[AXY]` with only X bold respectively

#### Scenario: PB-26 The join writer sees XY before joining

- **GIVEN** Bob sees `[A][XY]` from the document or a received update before joining
- **WHEN** Carol edits `[AXY]` and Bob receives her edit before undoing his join
- **THEN** q before A or after A yields `[qA][XY]` or `[Aq][XY]` respectively
- **AND** q after X or Y yields `[A][XqY]` or `[A][XYq]` respectively
- **AND** deleting X yields `[A][Y]` and formatting only X yields `[A][XY]` with X bold
- **AND** redo restores the joined text with Carol's change intact

### Requirement: Distinguish structural intent from content removal

The store and collaboration writer SHALL distinguish joins, splits, moves, deletion, replacement, and review decisions. A command affecting several breaks SHALL capture the complete ordered operation before removing its sources. The system SHALL preserve each command's paragraph identity and property rules.

#### Scenario: PB-13 Rejecting an inserted break preserves offline typing

- **GIVEN** the first paragraph mark in `[Second][][Third]` carries an insertion
- **WHEN** Alice types X in the empty paragraph while Bob rejects the inserted break
- **THEN** the result is `[SecondX][Third]` and undo restores `[Second][X][Third]` with the insertion
- **AND** each command retains the properties, section mark, and revision effects specified by the store

#### Scenario: PB-14 Replacing a table cell deliberately removes content

- **GIVEN** a selected cell contains an empty paragraph followed by A1b
- **WHEN** Alice appends -p to A1b offline and Bob replaces the selected cells with MK
- **THEN** the replacement cell contains MK without the removed paragraph's suffix
- **AND** undo restores the removed paragraph with Alice's edit

#### Scenario: PB-15 Multiple breaks and explicit deletion

- **GIVEN** `[AB][CD][EF]` and an offline insertion of X after F
- **WHEN** one command replaces the range from after A to before F with q
- **THEN** all readers show `[AqFX]` after delivery and `[AB][CD][EFX]` after undo
- **AND** a disallowed cross-cell join leaves the document, journal, and shared state unchanged

#### Scenario: PB-16 Rich content survives a join and a split

- **GIVEN** `[A][B◊C]` with bold B, an empty run, one drawing ◊, and a bookmark around B through C
- **WHEN** Bob joins and Alice receives `[AB◊C]` and splits immediately before the bookmark
- **THEN** `[A][B◊C]` retains the empty run after B, bold B, one drawing, and the original bookmark pair
- **AND** both marker identities, the drawing reference, and the wrapper order survive save and reopen

#### Scenario: PB-17 Formatting changes no text position

- **GIVEN** Alice types 1 on the right of `[A][]` and then 0 after A
- **WHEN** Bob joins, receives only 1, and makes 1 bold before 0 arrives
- **THEN** both client orders show `[A01]` after delivery and after undo and redo of the formatting

#### Scenario: PB-18 A move preserves identity and a paste creates a copy

- **GIVEN** `[AB][D]` and Alice's offline insertion of x after B
- **WHEN** a supported move transfers B to the end of D
- **THEN** delivery yields `[A][DBx]` with B and x at the destination exactly once
- **AND** copying B there instead gives `[ABx][DB]` with independent identities

### Requirement: Use one placement result for every reader

The system SHALL map logical positions to the same visible spans for editing, history, presence, and materialization. The checks SHALL verify expected content independently of agreement among replicas.

#### Scenario: PB-19 Placement changes without a new character

- **GIVEN** the reader shows `[AX][B]` with X assigned to A by a placement record
- **WHEN** only that record moves X before B
- **THEN** the live reader invalidates both paragraphs and shows `[A][XB]`
- **AND** undo gives `[AX][B]` and redo gives `[A][XB]`
- **AND** the readers agree with the expected content after delivery, undo, redo, reconnect, and a fresh room load
- **AND** saved documents preserve canonical content and reopened semantic digests without collaboration metadata

#### Scenario: PB-20 Selection follows the same text

- **GIVEN** Alice selects the musical symbol 𝄞 in `[A][𝄞B]` from UTF-16 offsets 0 to 2 or in reverse
- **WHEN** Bob joins the paragraphs
- **THEN** `[A𝄞B]` shows the selection at offsets 1 and 3 in the same direction on both editors
- **AND** replacing that selection with X produces `[AXB]` with the caret after X

### Requirement: Bound work and preserve recoverable state

The implementation SHALL meet the existing collaboration and editor budgets. It SHALL bound resource use for invalid or incomplete shared records. It SHALL preserve the last valid document and pending edits when placement cannot complete.

#### Scenario: PB-21 History grows without changing an unrelated paragraph

- **WHEN** a writer doubles a sequence of joins and reversals and then types in an unrelated paragraph
- **THEN** the unrelated edit does not traverse the accumulated history
- **AND** index construction and removal avoid quadratic work and meet the existing budget checks

#### Scenario: PB-22 A dependency arrives late or contains a cycle

- **WHEN** an update references an unavailable identity
- **THEN** the reader waits within a bounded limit and rechecks the affected locations when the dependency arrives
- **AND** a cycle, invalid record, or exceeded limit reports a recoverable failure without publishing a partial document

### Requirement: Prove compatibility and safe retirement

The implementation SHALL test the chosen writer against released readers before selecting a format. It SHALL keep identities available while an accepted offline update or undo can reference them. It SHALL follow the existing release policy when shared meaning changes.

#### Scenario: PB-23 A compatible writer corrects a bad operation

- **GIVEN** the PB-01 input, two client orders, and the released and candidate versions of each writer
- **WHEN** the candidate writes the join and either writer types
- **THEN** both readers must show `[A09X!][D]` for a compatible change
- **AND** a released join writer must match the released control on both readers for the same IDs and input
- **AND** an incompatible combination refuses before mutation

#### Scenario: PB-24 Shared meaning changes

- **WHEN** the same state produces different document content on released and candidate readers
- **THEN** incompatible participants refuse synchronization before applying updates
- **AND** the upgrade retains the original generation and verifies the new generation before switching writers
- **AND** interruption and rollback preserve edits accepted after the backup

#### Scenario: PB-25 A disconnected writer returns after compaction

- **WHEN** an earlier generation sends pending updates after referenced identities have retired
- **THEN** the room rejects the stale updates before mutation and preserves them for explicit recovery
- **AND** the editor never guesses a destination from the nearest current paragraph

### Requirement: Preserve interval ownership across compound commands

The placement rule SHALL account for each inserted span by its creation operation and original interval. It SHALL preserve the order within and between source paragraphs. Each absence SHALL have an explicit cause. A formatting change, join, or deleted neighbor SHALL NOT transfer ownership.

#### Scenario: PB-27 An empty side receives text

- **GIVEN** `[Second][][Third]` and offline X in the empty paragraph
- **WHEN** another participant joins that paragraph into Second
- **THEN** delivery produces `[SecondX][Third]`, undo gives `[Second][X][Third]`, and redo gives `[SecondX][Third]`
- **AND** joining `[][DEF]` with offline Xa in the first paragraph produces `[XaDEF]`
- **AND** joining DEF into the empty paragraph of `[P][][DEF]`, appending !, and joining into P gives `[PXDEF!]` with offline X

#### Scenario: PB-28 Join order cannot change source order

- **GIVEN** `[P][][][][D]` and offline X, Y, and Z in successive empty paragraphs
- **WHEN** Bob removes all four breaks in any order
- **THEN** delivery and redo give `[PXYZD]` and undo restores only the last removed break at its original gap
- **AND** two independent XX insertions in `[A][][][D]` yield `[AXXXX][D]` after both empty paragraphs join A
- **AND** a prefix ! before Xa and Y in the next paragraph of `[][][DEF]` gives `[!XaYDEF]` after both joins
- **GIVEN** four populated paragraphs `[One ][two ][three ][four]`
- **WHEN** two offline authors each remove at least one break and together remove all three exactly once
- **THEN** every removal order gives `[One two three four]` on delivery and redo
- **AND** undoing Bob's last join restores only that break, with each word on its original side
- **GIVEN** Bob joins AB and CD in `[AB][CD][E]`
- **WHEN** Bob joins E or splits after C and then undoes only that command
- **THEN** both editors show `[ABCD][E]` and either author can type at any of the five gaps in ABCD
- **AND** typing x and y after B in separate undo steps gives `[ABxyCD][E]`, then `[ABxCD][E]` on undo and `[ABxyCD][E]` on redo
- **GIVEN** Bob joins `[AB][CD][EF]` in either order
- **WHEN** either author splits after B, C, or D and types x and y after the first character on the right
- **THEN** both keys stay on the right, and undo and redo of y leave x in place
- **AND** a split after C gives `[ABC][DxEF]`, then `[ABC][DxyEF]`, then `[ABC][DxEF]` on undo and `[ABC][DxyEF]` on redo
- **AND** typing x and y directly at the caret after splitting after C gives `[ABC][xyDEF]`
- **GIVEN** Alice joins `[AB][CD]` and Bob splits after C
- **WHEN** Bob undoes his split and Alice undoes her join
- **THEN** the results are `[ABCD]` and `[AB][CD]`
- **WHEN** Alice redoes her join and Bob redoes his split
- **THEN** the results are `[ABCD]` and `[ABC][D]`
- **GIVEN** Alice joins `[Hello][world]` and Bob types `_` at the old break
- **WHEN** Alice splits after He
- **THEN** the result is `[He][llo_world]`. Undo gives `[Hello_world]` and redo restores the split.
- **GIVEN** Alice joins `[AB][CD]` and Bob splits after A
- **WHEN** Bob deletes B and types x without moving the caret
- **THEN** the results are `[A][CD]` and `[A][xCD]`
- **WHEN** Bob undoes both commands and redoes them
- **THEN** undo gives `[A][CD]` and `[A][BCD]`. Redo gives `[A][CD]` and `[A][xCD]`.
- **GIVEN** Alice joins `[A][BC]` and deletes A
- **WHEN** Bob splits after B and Alice undoes her deletion
- **THEN** A returns before B in `[AB][C]`. Redo leaves `[B][C]`.
- **GIVEN** Alice joins CDE and FG in `[AB][CDE][FG]` and splits after D
- **WHEN** Bob rejoins CD and EFG, Alice joins AB to CDEFG, and Bob undoes his join
- **THEN** the result is `[ABCD][EFG]`. Redo gives `[ABCDEFG]`.
- **GIVEN** Bob removes the last break and then the first in `[One ][two ][three]`
- **WHEN** Alice types `big ` before three and Bob undoes his last join
- **THEN** the result is `[One ][two big three]` and redo gives `[One two big three]`

#### Scenario: PB-29 Explicit deletion names its own target

- **GIVEN** Bob deletes the observed X in `[A][X]` and joins the paragraphs
- **WHEN** Bob undoes only the join
- **THEN** `[A][]` retains the deletion and redo yields `[A]`
- **AND** clearing BC in `[A][BC]` and then joining keeps an unseen x before, inside, or after BC as `[Ax]`
- **AND** undo of that join gives `[A][x]` and undo of the deletion restores BC around x at its original position
- **AND** joining the blank paragraph in `[P][AB][][C]`, deleting B, and joining into P keeps offline X as `[PAX][C]`
- **AND** if two authors each delete X from `[A][X]`, either author's first undo leaves `[A][]`
- **AND** only undoing both deletions restores `[A][X]`
- **GIVEN** Alice joins A and B in `[A][B][C]`, Bob deletes A, and Alice joins B and C
- **WHEN** Bob undoes his deletion, Alice undoes her second join, and both redo in reverse order
- **THEN** the four results are `[ABC]`, `[AB][C]`, `[ABC]`, and `[BC]`
- **WHEN** Alice undoes her second join, Bob undoes his deletion, and both redo in reverse order
- **THEN** the four results are `[B][C]`, `[AB][C]`, `[B][C]`, and `[BC]`
- **AND** the same rule applies if Bob deletes across the former first break and leaves text before the second join
- **AND** deleting ABB after the first join in `[AB][BC][D]` leaves `[C][D]`

#### Scenario: PB-30 A split preserves delayed text on its side

- **GIVEN** Alice types 12 after A and x in the next paragraph of `[A][][DE]`
- **WHEN** Bob joins, receives only 12, and splits before 1
- **THEN** delivery gives `[A][12x][DE]`, undo gives `[A12x][DE]`, and redo restores the split
- **AND** a delayed 3 after 2 gives `[A][123x][DE]`
- **AND** if Bob also joins DE before the split, delivery gives `[A][12xDE]` or `[A][123xDE]`
- **AND** starting with `[][][DE]` leaves the first result paragraph empty in all four cases
- **AND** splitting `[AB]` after A following a join of `[AB][][C]` places offline X as `[A][BX][C]`
- **AND** x and y in successive empty paragraphs of `[A][][][D]` stay in source order after 2
- **AND** receiving either x or y first and splitting after 1 gives `[A1][2xy][D]`
- **AND** inserting ! just before 2 before the same split gives `[A1][!2xy][D]`

#### Scenario: PB-31 A later join or split preserves the original typing order

- **GIVEN** Alice types X and then Y in the first empty paragraph of `[A][][][D]` and Z in the second
- **WHEN** Bob joins the first paragraph break, receives only X, and removes the second break
- **THEN** delivery and redo produce `[AXYZ][D]` and undo gives `[AXY][Z][D]`
- **AND** in `[A][][][][D]`, Alice types XY and Z in the last two empty paragraphs and U in the first
- **AND** Bob removes the first two breaks in either order before receiving X. He then removes the break before Z
- **AND** delivery gives `[AUXYZ][D]`. Undo gives `[AUXY][Z][D]`. Both examples also apply without A

For the numeric cases, Alice types 12 after A and later types 3 after 2. Bob joins the paragraph after A into A before he receives 12. Each row starts a separate room. Redo restores the result after delivery.

| Case and starting paragraphs | What Bob sees and does | After delivery | After undo |
| --- | --- | --- | --- |
| Continue left in `[A][][DE]`. Alice types xy in the empty paragraph before typing 3. | He sees `[A12xy][DE]` and splits between x and y. | `[A123x][y][DE]` | `[A123xy][DE]` |
| Continue left with the same edits. | He sees `[A12xy][DE]` and joins DE. | `[A123xyDE]` | `[A123xy][DE]` |
| Move in `[P][A][][DE]`. Alice types x in the empty paragraph. | He sees `[P][A12][DE]` and joins into P. | `[PA123x][DE]` | `[P][A123x][DE]` |
| Move with the same edits. | He also joins DE before receiving 12, then joins into P. | `[PA123xDE]` | `[P][A123xDE]` |
| Join again in `[A][][][DE]`. Alice types x and y in successive empty paragraphs. | He sees `[A12][][DE]` and joins the empty paragraph. | `[A123xy][DE]` | `[A123x][y][DE]` |
| Join again with the same edits. | He also joins DE after the empty paragraph. | `[A123xyDE]` | `[A123xy][DE]` |

For each Move and Join again row, also start with an empty paragraph in place of A. Remove A from all views. With either start, also omit 3 from all views when Alice never types it.

#### Scenario: PB-32 Concurrent ties cannot cross a boundary

- **GIVEN** Alice inserts 12 on the right of `[A][][D]` and later x after A
- **WHEN** Bob joins, receives only 12, inserts ! after A, and splits between 1 and 2
- **THEN** both x and ! precede 1, giving `[Ax!1][2][D]` or `[A!x1][2][D]` in the required tie order
- **AND** undo and redo keep that order, including when Bob joins the D paragraph instead of splitting
