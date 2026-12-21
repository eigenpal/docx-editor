## ADDED Requirements

### Requirement: Reuse the painted text line for native selection

The native selection SHALL match a complete search. An unambiguous text position SHALL require only its current line.

#### Scenario: Keep the same text position

- **WHEN** a collapsed caret lies inside a text line or at a paragraph endpoint
- **THEN** the native node and offset match the complete lookup

#### Scenario: Respect ambiguous positions

- **WHEN** a selection crosses lines or depends on a field, drawing, wrap, or explicit line choice
- **THEN** the existing search determines the correct endpoint

#### Scenario: Verify the next key

- **WHEN** a paste extends the current paragraph across pages
- **THEN** the editor reads no spans outside the caret line for an unambiguous paste and the next key

#### Scenario: Check history

- **WHEN** the user undoes and redoes the input
- **THEN** the text and selection agree with the document model
