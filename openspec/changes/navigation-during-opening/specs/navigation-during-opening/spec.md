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
