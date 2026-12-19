## ADDED Requirements

### Requirement: Preserve the original sides of a paragraph break

The collaboration layer SHALL preserve every accepted insertion exactly once unless a specified operation removes it. It SHALL preserve the order of the two sides of a joined break regardless of delivery or client ID. An empty paragraph SHALL retain a position without requiring a neighboring character.

#### Scenario: Both paragraphs contain text

- **GIVEN** either the seed or a received update supplies `[A0][X][D]`
- **WHEN** Alice appends 9 to the first paragraph and ! to the second while Bob joins the first two paragraphs
- **THEN** both client orders produce `[A09X!][D]`
- **AND** Bob's undo restores `[A09][X!][D]` and redo restores `[A09X!][D]`

#### Scenario: A third break disappears after partial delivery

- **GIVEN** four paragraphs `[A][][][]`
- **WHEN** Alice types 1 after A and 2 in the third paragraph while Bob removes the first two breaks
- **AND** Bob receives those edits before removing the last break
- **THEN** he sees `[A12][]` followed by `[A12]`
- **AND** delayed X in the original second paragraph and Z in the fourth produce `[A1X2Z]`

#### Scenario: The author splits before an update arrives

- **GIVEN** Alice types 12 after A in `[A][][D]` and x in the empty paragraph
- **WHEN** Bob joins the first two paragraphs, receives only 12, and splits between 1 and 2
- **THEN** receiving x produces `[A1][2x][D]`
- **AND** a later 3 following the original 2 produces `[A1][23x][D]`

#### Scenario: Equal text loses its neighbor

- **WHEN** participants insert identical letters on opposite sides and another edit deletes a neighboring character
- **THEN** each surviving letter retains its own logical identity and original side
- **AND** deleting either visible letter removes only that identity

### Requirement: Restore only the effect of the selected operation

The collaboration layer SHALL distinguish each participant's contribution to a join. It SHALL distinguish the text an edit kept with the survivor from text the author never saw. Undo and redo SHALL preserve these distinctions across changes of physical storage identity.

#### Scenario: Two participants remove the same break

- **WHEN** Alice and Bob independently remove the same break and Alice undoes her join
- **THEN** Bob's join keeps the break hidden
- **AND** Bob's undo restores one break with no duplicate text

#### Scenario: An author restores an edit before another author restores the break

- **GIVEN** Alice types XY in the empty paragraph of `[A][]` and Bob joins it into A
- **AND** Alice sees AXY, inserts ! between X and Y, then undoes and redoes !
- **WHEN** Bob undoes his join and Carol delivers an unseen Z from the original right paragraph
- **THEN** either delivery order produces `[AX!Y][Z]`
- **AND** subsequent typing on either side stays in the selected paragraph

#### Scenario: Undo removes one observation

- **GIVEN** Alice edits `[AXY]` to `[AX!Y]` and then `[AX!?Y]` while Carol's Z remains unseen
- **WHEN** Alice undoes only `?` before Bob restores the break after A
- **THEN** the result after delivery is `[AX!Y][Z]`

#### Scenario: Undo removes both observations

- **GIVEN** Alice edits the joined XY in `[AXY]` twice while Carol's Z remains unseen
- **WHEN** Alice undoes both edits before Bob restores the break after A
- **THEN** the result is `[A][XYZ]` or `[A][ZXY]` according to the original concurrent order

### Requirement: Distinguish structural intent from content removal

The store and collaboration writer SHALL distinguish joins, splits, moves, deletion, replacement, and review decisions. A command affecting several breaks SHALL capture the complete ordered operation before removing its sources. The system SHALL preserve each command's paragraph identity and property rules.

#### Scenario: Rejecting an inserted break preserves offline typing

- **WHEN** Alice types X in an empty paragraph while Bob rejects the inserted break before it
- **THEN** X follows the preceding text exactly once as it does after a content-preserving Backspace
- **AND** each command retains the properties, section mark, and revision effects specified by the store

#### Scenario: Replacing a table cell deliberately removes content

- **GIVEN** a selected cell contains an empty paragraph followed by A1b
- **WHEN** Alice appends -p to A1b offline and Bob replaces the selected cells with MK
- **THEN** the replacement cell contains MK without the removed paragraph's suffix
- **AND** undo restores the removed paragraph with Alice's edit

#### Scenario: Multiple breaks and explicit deletion

- **WHEN** one command removes several sibling breaks and an explicit text range
- **THEN** the reader preserves surviving spans in their original order and excludes the explicitly deleted identities
- **AND** a disallowed cross-cell join leaves the document, journal, and shared state unchanged

#### Scenario: Rich content survives a join and a split

- **WHEN** a supported edit crosses runs, empty text elements, bookmarks, or inline drawings
- **THEN** the result preserves surviving node identities, wrapper order, run properties, and paired markers

#### Scenario: Formatting changes no text position

- **GIVEN** Alice types 1 on the right of `[A][]` and then 0 after A
- **WHEN** Bob joins, receives only 1, and makes 1 bold before 0 arrives
- **THEN** both client orders show `[A01]` after delivery and after undo and redo of the formatting

#### Scenario: A move preserves identity and a paste creates a copy

- **WHEN** an author moves text and another author continues typing in the moved span
- **THEN** the supported move preserves that continuation at the destination exactly once
- **AND** pasting the same visible text elsewhere creates independent identities

### Requirement: Use one placement result for every reader

The system SHALL map logical positions to the same visible spans for editing, history, presence, and materialization. The checks SHALL verify expected content independently of agreement among replicas.

#### Scenario: Placement changes without a new character

- **WHEN** a boundary changes ownership or visibility through metadata alone
- **THEN** the live reader invalidates both former and current destinations
- **AND** the readers agree with the expected content after delivery, undo, redo, reconnect, and a fresh room load
- **AND** saved documents preserve canonical content and reopened semantic digests without collaboration metadata

#### Scenario: Selection follows the same text

- **WHEN** a split or join moves either endpoint of a selection containing non-BMP text
- **THEN** both selection directions preserve the intended endpoints at valid UTF-16 boundaries
- **AND** the remote cursor follows the same logical text and the next edit affects the selected position

### Requirement: Bound work and preserve recoverable state

The implementation SHALL meet the existing collaboration and editor budgets. It SHALL bound resource use for invalid or incomplete shared records. It SHALL preserve the last valid document and pending edits when placement cannot complete.

#### Scenario: History grows without changing an unrelated paragraph

- **WHEN** a writer doubles a sequence of joins and reversals and then types in an unrelated paragraph
- **THEN** the unrelated edit does not traverse the accumulated history
- **AND** index construction and removal avoid quadratic work and meet the existing budget checks

#### Scenario: A dependency arrives late or contains a cycle

- **WHEN** an update references an unavailable identity
- **THEN** the reader waits within a bounded limit and rechecks the affected locations when the dependency arrives
- **AND** a cycle, invalid record, or exceeded limit reports a recoverable failure without publishing a partial document

### Requirement: Prove compatibility and safe retirement

The implementation SHALL test the chosen writer against released readers before selecting a format. It SHALL keep identities available while an accepted offline update or undo can reference them. It SHALL follow the existing release policy when shared meaning changes.

#### Scenario: A compatible writer corrects a bad operation

- **WHEN** released and candidate readers interpret the candidate's writes and stored state identically
- **AND** both writer directions pass the compatibility checks
- **THEN** an older writer's existing error alone does not require migration

#### Scenario: Shared meaning changes

- **WHEN** the same state produces different document content on released and candidate readers
- **THEN** incompatible participants refuse synchronization before applying updates
- **AND** the upgrade retains the original generation and verifies the new generation before switching writers
- **AND** interruption and rollback preserve edits accepted after the backup

#### Scenario: A disconnected writer returns after compaction

- **WHEN** an earlier generation sends pending updates after referenced identities have retired
- **THEN** the room rejects the stale updates before mutation and preserves them for explicit recovery
- **AND** the editor never guesses a destination from the nearest current paragraph
