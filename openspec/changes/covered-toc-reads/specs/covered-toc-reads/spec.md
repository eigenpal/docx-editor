## ADDED Requirements

### Requirement: Check table of contents coverage on each selection

The editor SHALL check the current selection against each selectable table of contents paragraph. The check SHALL preserve the removal order, surviving text, and protected content.

#### Scenario: Extend a selection

- **WHEN** a selection moves over a complete table of contents and ordinary text
- **THEN** the guard checks the endpoints and relevant paragraphs using the existing order index
- **AND** moving an endpoint back inside the table excludes the incomplete table

#### Scenario: Restore a source part

- **WHEN** Undo or Redo restores a recent input in the generated read benchmark
- **THEN** the engine checks the plan again without rebuilding complete node indexes
- **AND** the reported identifiers match the generated controls in order

#### Scenario: Evict prior reads

- **WHEN** the editor exceeds the limit of four source parts or 512 node answers per source part
- **THEN** missing entries use the canonical node lookup
- **AND** no cached node answer authorizes a deletion
