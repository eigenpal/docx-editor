## ADDED Requirements

### Requirement: Reuse selected chart information

The chart toolbar SHALL use the published selection state and preserve the mode, protection, and chart capability checks.

#### Scenario: Render all controls

- **WHEN** ten controls request state from the same native snapshot
- **THEN** the toolbar needs no data or format query

#### Scenario: Edit only data

- **WHEN** a user adds a category to a selected chart
- **THEN** one data query provides the edit and the toolbar skips the format query

#### Scenario: Update chart selection

- **WHEN** the chart, protection, or editing mode changes
- **THEN** the next control states use the latest capabilities and values

#### Scenario: Read through another host

- **WHEN** an editor supplies its own selection state
- **THEN** controls use its queries and report refusals as before
