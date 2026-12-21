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

#### Scenario: Display a chart in both adapters

- **WHEN** either adapter displays compact and full chart controls for a native selection
- **THEN** the controls share the format and series count without reading the workbook
- **AND** the built-in pane reads the chart data once for its data fields
- **AND** a custom pane that requests the full view receives independent data and formatting

#### Scenario: Retain an earlier format

- **WHEN** a control keeps the format before changing the chart type
- **THEN** the next selection has the updated format and the original format stays unchanged
