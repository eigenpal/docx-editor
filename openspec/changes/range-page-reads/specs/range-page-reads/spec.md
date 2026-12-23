## ADDED Requirements

### Requirement: Read only the pages that hold a range

A range read SHALL return the same pages as a check of every page. When the layout has its display order, it SHALL visit only the pages that it returns. Other steps, such as the first move to another line, can read more pages.

A page holds a paragraph when it draws a line segment of the paragraph, or when one of its fragments has the name of the paragraph. A range includes each page that holds a paragraph between its ends.

#### Scenario: Find a range on the last page

- **WHEN** the layout has its display order and a range starts and ends on the last page of a long document
- **THEN** the search for the pages of the range visits no earlier page

#### Scenario: Show some pages of a long selection

- **WHEN** a selection starts on a later page and only some of its pages are visible
- **THEN** those pages show the same rectangles and paragraph marks as in the complete result

#### Scenario: Read a range by another order

- **WHEN** a range read uses a paragraph order for the first time
- **THEN** it looks up each paragraph once per page that holds it, and a repeated read looks up only the ends

#### Scenario: Cross page and section boundaries

- **WHEN** a paragraph continues on later pages, a table row breaks across pages, or a section leaves a blank page
- **THEN** the range includes every page that draws one of its paragraphs

#### Scenario: Join two paragraphs where a page ends

- **WHEN** a tracked deletion joins two paragraphs and the page ends at the join
- **THEN** a range in the second paragraph includes that page, paints nothing on it, and reports the formatting of the joined paragraph

#### Scenario: Keep an unplaced range complete

- **WHEN** one end of the range is outside the body order, as in a nested table row that an exact row height hides
- **THEN** the read keeps every page

#### Scenario: Follow document changes

- **WHEN** a local edit, a remote edit, undo, or redo changes the paragraphs that a page draws or names
- **THEN** the next range read uses the new pages

#### Scenario: Use several editors in turn

- **WHEN** one editor is edited while others keep their selections
- **THEN** each editor keeps its own pages, highlight, and selection direction, and only the edited one reports a change
