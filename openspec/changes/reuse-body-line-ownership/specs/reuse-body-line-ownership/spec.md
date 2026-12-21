## ADDED Requirements

### Requirement: Reuse known paragraph ownership

Page membership SHALL match the result of reading every line, span, and inline drawing.

#### Scenario: Check large input

- **WHEN** an edit moves many ordinary paragraphs
- **THEN** membership reads reuse the original paragraph identifier without inspecting the line contents

#### Scenario: Check composed content

- **WHEN** a fragment draws more than one paragraph or comes from an unknown producer
- **THEN** the full walk preserves all named paragraphs

#### Scenario: Check the next key

- **WHEN** typing follows a large paste
- **THEN** the caret and text belong to the updated document
