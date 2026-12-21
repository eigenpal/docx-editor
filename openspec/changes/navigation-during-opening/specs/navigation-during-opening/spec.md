## ADDED Requirements

### Requirement: Stable text destinations

A body link SHALL land at the text after leading page and column breaks, including during progressive opening.

#### Scenario: Check the first key during opening

- **WHEN** a user follows a link to ordinary body text past the visible prefix
- **THEN** the next key edits the target text without forcing a complete layout for the jump

#### Scenario: Check consecutive column breaks

- **WHEN** an empty continuation follows a column break before another break
- **THEN** the destination skips the continuation and preserves authored blank paragraphs

#### Scenario: Check the deferred reveal

- **WHEN** the user selects a bookmark range beyond the first pages
- **THEN** later scrolling preserves both selection endpoints

#### Scenario: Check a destination that depends on layout

- **WHEN** a frame, a hidden mark, a manual break, or a revision can change the first visible text
- **THEN** the first edit during opening matches the same edit after complete layout in the selected review view

#### Scenario: Check an explicit mark after a break

- **WHEN** a bookmark starts after a final column break or on a split page mark
- **THEN** the caret, page reference, and paragraph start all use the page that holds the mark

#### Scenario: Check a field that spans paragraphs

- **WHEN** a leading break precedes a field whose instruction ends in another paragraph
- **THEN** the next key reaches the first visible result and preserves the instruction

#### Scenario: Keep focus during a deferred jump

- **WHEN** a user activates a focused link and its page leaves the viewport before the destination appears
- **THEN** the editor receives the next key and independent controls keep focus on programmatic jumps

#### Scenario: Check a bookmark in field codes

- **WHEN** a bookmark is in a paragraph that starts or ends inside the field codes of a complex field
- **THEN** the jump and the next key match their results after complete layout and preserve field codes

#### Scenario: Refuse a hidden field-code target during opening

- **WHEN** a bookmark is in a paragraph wholly inside the field codes of a closed field, in the body or a table cell
- **THEN** the jump is refused from the layout block list of the active review view, and opening stays pending

#### Scenario: Keep opening pending after a tracked field

- **WHEN** a complete field in a tracked insertion or deletion precedes an ordinary bookmark target
- **THEN** the jump moves the caret without complete layout, in each review view

#### Scenario: Keep opening pending after a tracked table of contents

- **WHEN** a table of contents with tracked paragraph marks or tracked runs precedes an ordinary bookmark target
- **THEN** the jump uses the active review view and moves the caret without waiting for complete layout

#### Scenario: Keep opening pending after an unclosed field

- **WHEN** a field has no end and precedes an ordinary bookmark target
- **THEN** the jump and the next key match the results after complete layout while opening stays pending

#### Scenario: Preserve field codes across custom XML

- **WHEN** a paragraph in block-level custom XML contains field codes from the enclosing flow
- **THEN** a write cannot insert or remove a paragraph mark in those codes

### Requirement: Preserve the selection during opening

An edit that reaches beyond the visible pages SHALL give the same document and caret as the edit after layout.

#### Scenario: Replace an opening selection

- **WHEN** a user types, deletes, or inserts a picture over a forward or backward selection during opening
- **THEN** the editor uses the complete selection and preserves Undo and Redo
- **AND** plain body text can supply missing paragraphs without waiting for every page
- **AND** the command reuses those paragraph texts while the document and selection stay unchanged

#### Scenario: Resolve an ambiguous endpoint

- **WHEN** the editor cannot prove that the selected text matches the model text
- **THEN** it uses the completed layout before it plans the replacement

#### Scenario: Delete at a caret past the opening pages

- **WHEN** a user presses Backspace or Delete before the caret page appears
- **THEN** the editor removes the same text as it would after opening
- **AND** repeated edits in Suggesting mode respect the displayed revisions
- **AND** repeated reads reuse the same paragraph text only while the document and revision visibility permit it
- **AND** the editor resolves the layout before using uncertain character or word boundaries

#### Scenario: Move a caret before its page appears

- **WHEN** a caret or selection endpoint falls outside the pages that the editor has finished
- **AND** the user moves or extends that selection with the keyboard
- **THEN** the next edit, Undo, and Redo use the same positions as after opening
- **AND** Left and Right can collapse a selection within one plain left-to-right paragraph without finishing the document
- **AND** the editor resolves uncertain visual positions through layout

#### Scenario: Measure the destination of a horizontal arrow

- **WHEN** Left or Right moves a single body caret during opening
- **AND** the paragraph and its successor give the editor enough information to move
- **THEN** the editor finds the paragraph while sizing the next layout steps
- **AND** the editor can leave later pages to open in the background
- **AND** a later request for all pages still completes the layout
- **AND** the editor finishes the layout first when notes can change the available page space
