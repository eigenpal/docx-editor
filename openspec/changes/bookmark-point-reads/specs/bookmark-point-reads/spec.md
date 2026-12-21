## ADDED Requirements

### Requirement: Direct bookmark name checks

Looking up a bookmark by name SHALL preserve case-insensitive first-match and duplicate rules without creating selection summaries.

#### Scenario: Check Go To and missing names

- **WHEN** a name is present or missing
- **THEN** the result uses no bookmark lists and copies no paragraph IDs

#### Scenario: Check live membership

- **WHEN** two listeners inspect a reversed selection
- **THEN** they agree on the start of the range and share the answer

#### Scenario: Check duplicate and hidden names

- **WHEN** a story or bookmark changes and history restores it
- **THEN** a fresh read returns the correct first record and copy count

#### Scenario: Move within a paragraph

- **WHEN** a caret moves in one paragraph without crossing a bookmark start or passing its inclusive end
- **THEN** the same immutable rows stay valid
- **AND** moving across either boundary updates membership, including at a collapsed bookmark

#### Scenario: Call an editor from another editor

- **WHEN** a selection callback checks a bookmark in another editor with different field settings
- **THEN** the destination editor uses its own saved field offsets and includes pending typing

#### Scenario: Change one story

- **WHEN** the body or a header changes and a different reader requests bookmarks
- **THEN** the reader uses the changed story and reuses the unchanged pairs from the previous request
