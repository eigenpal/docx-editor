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

#### Scenario: Show an added or removed match early

- **WHEN** a local text edit of one body paragraph adds or removes a match of the active search
- **THEN** Find shows the new results in a task after the edit, before the typing pause, without a story walk
- **AND** an edit that only moves matches, an edit of another paragraph, or an edit that needs a walk waits for the debounced refresh
- **AND** the larger of the old and new result counts determines the minimum interval between early updates
- **AND** a full list uses the maximum wait, and a short list uses the corresponding fraction of that wait
- **AND** the early check reads the text of the edited paragraph once, and the update uses that read
- **AND** a new list that exceeds the interval budget is refused before Find builds it
- **AND** an editor with editable field results reads in its own field-results mode, so early and complete answers agree
- **AND** an early answer joins the recent roots for Undo and Redo, in place of the cancelled debounced refresh

#### Scenario: Show an early match in a document with other stories

- **WHEN** a local text edit of one direct body paragraph adds or removes a match, and the document has a header, a footer, or notes
- **THEN** Find shows the new results early with the kept matches of the other stories, without a walk of the body or of the notes
- **AND** the edited paragraph held no note reference before the edit and holds none after it
- **AND** each notes part and each painted header and footer story is the same part and root, in the same order
- **AND** an edit after a paragraph that nests another, such as a text box, shows early when the edited paragraph nests none
- **AND** an edit of a paragraph that nests another waits for the debounced refresh
- **AND** a remote change, a change to another story, or a package change between the edits waits for the debounced refresh
- **AND** the interval budget counts the kept matches of the other stories
- **AND** the complete refresh after an early check that kept the count reuses the same evidence, without a note reference scan

#### Scenario: Keep the other stories after an edit in a nested block

- **WHEN** a local text edit changes one paragraph in a table cell or a control, or one paragraph after a table, and the document has notes
- **THEN** the complete refresh keeps the answer of the headers, footers, and notes without a note reference scan
- **AND** the outermost paragraph that holds the edited paragraph had no note reference in the last scan, and holds none at any depth after the edit
- **AND** the editor finds that paragraph in the existing node index, and a missing index collects the other stories again

#### Scenario: Show matches while typing in or after a table or control

- **WHEN** a local text edit adds or removes a match in one indexed body paragraph in or after a table or control
- **THEN** Find uses the paragraph position from the previous search and checks the edited paragraph once
- **AND** it keeps at most 16,384 positions and uses only an existing node index outside the direct prefix
- **AND** it applies the same checks to notes, headers, footers, and the number of matches as for direct paragraphs
- **AND** a missing position, an ambiguous paragraph, or a refill without a direct starting position uses the complete refresh

#### Scenario: Highlight a match in a story that is not open

- **WHEN** a search finds a match in a header, footer, or notes part without a node index, or in a text box there
- **THEN** Find reads the matched paragraph by its path and checks its ID, and builds no index for the part
- **AND** the next query, the refresh after a body edit, and a remote text edit of that story build no index either
- **AND** a paragraph that is not at its path, such as one a session created, uses the node index
- **AND** opening the story, by a jump to a match or by a click, can build the index that its editing commands need
- **AND** a structural edit of the story, such as a paragraph split, can also build an index
