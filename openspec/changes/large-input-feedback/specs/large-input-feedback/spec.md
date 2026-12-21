## ADDED Requirements

### Requirement: Verify visible opening and large input

The test SHALL check visible results before accepting a time. It SHALL report every response at or above 200 ms. Controlled runs SHALL fail for any such response.

#### Scenario: Separate opening from input

- **WHEN** the first numbered paragraph appears
- **THEN** record time from fixture delivery and report complete layout separately

#### Scenario: Check input pairs

- **WHEN** a large paste moves the caret
- **THEN** measure each response and the interval from the paste through the next visible key
- **AND** verify the text and caret after each input
- **AND** verify the previous model, layout, selection, and visible caret after each Undo

#### Scenario: Reject incorrect results

- **WHEN** the expected marker or caret is hidden or misplaced
- **THEN** reject the sample even when the editor model is correct
