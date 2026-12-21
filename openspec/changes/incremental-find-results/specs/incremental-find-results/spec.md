## ADDED Requirements

### Requirement: Find after a body edit

Find SHALL preserve visible text, context, order, run addresses and the exact truncation flag for each query.

#### Scenario: Check a local change

- **WHEN** one plain body paragraph changes under a single search
- **THEN** only the changed paragraph is matched when the earlier answer was complete
- **AND** two consumers of that query share the updated result

#### Scenario: Check the result cap

- **WHEN** an edit removes a match from a full, truncated result
- **THEN** refill from the remaining text and distinguish exact from truncated results
- **AND** scan the last result paragraph again if it can contain additional matches
- **AND** skip unaffected paragraphs before that boundary

#### Scenario: Check restored and mixed stories

- **WHEN** history restores an immutable story or the search changes shape
- **THEN** return the same answer as a new search and never reuse stale addresses

#### Scenario: Check an edit before a table

- **WHEN** a table or another container follows a run of direct body paragraphs
- **THEN** Find can reuse proven positions before the container after a local text edit
- **AND** Find must verify that a later edit cannot remove the evidence for a truncated answer
- **AND** a nested paragraph alone does not prove that the edit follows the last match

#### Scenario: Check several edits before one refresh

- **WHEN** several text edits change the same body paragraph before Find refreshes
- **THEN** Find matches only that paragraph, as after one edit with the same final text
- **AND** an edit of another paragraph, a structural change, or a skipped revision forces a complete search
- **AND** an edit before the first search records no search history

#### Scenario: Extend a short search

- **WHEN** a query stops at its cap and another query reads more direct body paragraphs
- **THEN** Find records the additional positions during that search
- **AND** a shorter query cannot discard the positions that Find already verified
- **AND** callers cannot change shared results through a single or batched answer

#### Scenario: Check a body edit with other stories

- **WHEN** a body edit changes no header, footer, or note story that a search reads
- **THEN** Find reuses the matches of those stories and updates only the body
- **AND** Find applies the shared match cap and truncation flag as one complete search does
- **AND** Find scans the other stories again if a story, a part, or a note reference changes
