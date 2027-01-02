import { describe, expect, test } from 'bun:test';
import { createT, en, localizeDisabledReason } from './index';

describe('localizeDisabledReason', () => {
  test.each([
    'the insert target is stale; insert the image again',
    'the insert target story is no longer active',
    'the insert target is no longer attached',
  ])('localizes the stale insert-target refusal: %s', (reason) => {
    expect(localizeDisabledReason(reason, createT(en))).toBe(en.imageInsert.errors.staleTarget);
  });
  test('asks the user to select the text again after a proofing refusal', () => {
    const reason = 'the proofing selection changed';
    expect(localizeDisabledReason(reason, createT(en))).toBe(
      en.disabledReason.proofingSelectionChanged
    );
    const t = createT({
      ...en,
      disabledReason: { ...en.disabledReason, proofingSelectionChanged: 'Translated refusal' },
    });
    expect(localizeDisabledReason(reason, t)).toBe('Translated refusal');
  });

  test('translates known chrome refusals', () => {
    const t = createT({
      ...en,
      disabledReason: {
        ...en.disabledReason,
        editorNotReady: 'Localized editor state',
      },
    });

    expect(localizeDisabledReason('editor is not ready', t)).toBe('Localized editor state');
  });

  test('explains why a missing bookmark leaves a field unchanged', () => {
    expect(
      localizeDisabledReason('the editor cannot find the bookmark for this field', createT(en))
    ).toBe(en.disabledReason.fieldBookmarkMissing);
  });

  test('preserves unknown engine diagnostics', () => {
    expect(localizeDisabledReason('custom refusal detail', createT(en))).toBe(
      'custom refusal detail'
    );
  });

  // The table is a plain object, so it answers these from its PROTOTYPE — with a function,
  // which the lookup then handed to `t()`. This is a `@public` entry point and the reason
  // reaching it comes from the engine, so the guard is cheap insurance rather than a live
  // bug; without it these throw rather than passing through.
  test.each(['constructor', 'toString', 'valueOf', 'hasOwnProperty', '__proto__'])(
    'passes %s through as an unknown diagnostic',
    (reason) => {
      expect(localizeDisabledReason(reason, createT(en))).toBe(reason);
    }
  );
});

describe('every refusal the section-break lane publishes is translatable', () => {
  // An engine `disabledReason` is text a user reads. English-in-the-engine is the pattern
  // here, but only paired with a `DISABLED_REASON_KEYS` entry — without one the string
  // reaches every locale raw, and nothing else catches that.
  const t = createT(en);

  test.each([
    'a section break can only be inserted in the editable document body',
    'a section break cannot be suggested before a section with another pending change; accept or reject that change first',
    'a section break cannot be inserted inside a table cell',
    'a section break cannot change a section that a locked or linked content control holds',
    'a section break cannot be inserted in locked or linked content',
    'the selection is not at a section break',
    'a section break in locked or linked content cannot be removed',
    'a section break with no paragraph after it cannot be removed',
    'a paragraph cannot be joined into a table while suggesting; turn off suggesting to join it',
    'a section break type cannot be changed while suggesting; turn off suggesting to change it',
    'section breaks can only be edited in the document body',
  ])('%s', (reason) => {
    const localized = localizeDisabledReason(reason, t);
    expect(localized).not.toBe(reason);
    expect(localized?.length ?? 0).toBeGreaterThan(0);
  });
});

test.each([
  'this content is locked; only alignment, indents, spacing, and line and page breaks can change',
  'this content is bound to data and cannot change',
])('the paragraph format refusal "%s" is translatable', (reason) => {
  expect(localizeDisabledReason(reason, createT(en))).not.toBe(reason);
});

test('the review navigation refusal is translatable', () => {
  // Previous change and Next change show this when no change is visible; Accept all and
  // Reject all already showed the same sentence in the reader's language.
  expect(localizeDisabledReason('no visible changes to review', createT(en))).toBe(
    en.disabledReason.noReviewChanges
  );
});

test('the empty reviewer roster refusal is translatable', () => {
  const reason = 'the document has no review authors';
  expect(localizeDisabledReason(reason, createT(en))).not.toBe(reason);
});

test.each([
  'this drawing is a chart; only delete applies, and it removes the whole chart',
  'a chart can be copied, cut or pasted only on its own, not with other content',
  'the copied chart is no longer available; copy the chart again',
])('the chart refusal %s is translatable', (reason) => {
  expect(localizeDisabledReason(reason, createT(en))).toBe(
    reason.startsWith('a chart can')
      ? en.disabledReason.chartClipboard
      : reason.startsWith('the copied')
        ? en.disabledReason.chartClipboardStale
        : en.disabledReason.chartDrawing
  );
});

test.each([
  [
    'deleting this shape as a suggestion would break a text box link or reference',
    'groupMemberReference',
  ],
  ['a drawing can be copied, cut, or pasted only in the body text', 'drawingClipboardStory'],
  [
    'a shape inside a group is cut with its group; press Escape to select the group',
    'groupMemberClipboard',
  ],
  ['a linked text box cannot be copied', 'linkedTextBoxClipboard'],
  ['this drawing links to data that is missing from the document', 'drawingClipboardParts'],
  ['this drawing is too large to paste outside the tab that copied it', 'drawingClipboardSize'],
  ['this selection cannot be pasted as a tracked change', 'untrackablePaste'],
  ['place the caret in the text to paste a drawing', 'drawingPasteCells'],
  ['this drawing cannot be pasted here', 'drawingPasteFailed'],
  ['this shape has no text to paste into; place the caret in the text to paste', 'shapePasteText'],
  [
    'the text in this text box cannot be edited; place the caret in the text to paste',
    'textBoxPaste',
  ],
  [
    'text cannot be pasted into a shape inside a group; press Escape to select the group',
    'groupMemberPaste',
  ],
  [
    'text cannot be pasted into a linked text box; place the caret in the text to paste',
    'linkedTextBoxPaste',
  ],
  ['this object cannot go inside a text box; paste it in the document body', 'textBoxPicturePaste'],
] as const)('the drawing clipboard refusal %s is translatable', (reason, key) => {
  expect(localizeDisabledReason(reason, createT(en))).toBe(en.disabledReason[key]);
});

test('the picture-selected insert refusal is translatable', () => {
  const reason =
    'in suggesting mode, a picture cannot be inserted while a drawing is selected; place the caret in text to insert a picture';
  expect(localizeDisabledReason(reason, createT(en))).not.toBe(reason);
});

test.each([
  'compact linear editing cannot preserve this equation source formatting',
  'compact linear text cannot spell this equation',
  'compact linear text cannot spell the properties of this matrix',
  'compact linear text spells a delimiter only as one fence pair around a matrix',
  'compact linear text spells only (), [], ||, and ‖‖ around a matrix',
  'compact linear text cannot spell the text of a matrix cell',
  'compact linear text cannot spell text that starts a matrix',
  'every row of a matrix needs the same number of cells',
  'the linear text is not a valid equation',
  'the linear text is too large for one equation',
  'the linear text is longer than 512 characters',
  'a matrix can have at most 64 rows and 64 columns',
  'this equation is too large to edit as compact linear text',
  'equation replacement is not supported in suggesting mode',
  'in suggesting mode, remove the whole equation block rather than one equation',
])('the equation popover refusal %s is translatable', (reason) => {
  expect(localizeDisabledReason(reason, createT(en))).not.toBe(reason);
});

test('the content-lock formatting refusal is translatable', () => {
  const reason = 'this content is locked';
  expect(localizeDisabledReason(reason, createT(en))).not.toBe(reason);
});

test.each([
  ['suggesting cannot move a table; stop suggesting to move it', 'tableMoveSuggesting'],
  [
    'a row inside a content control or custom XML prevents tracked table deletion',
    'tableDeleteWrapped',
  ],
  [
    'a row or cell inside a content control or custom XML prevents this table change',
    'tablePartWrapped',
  ],
  ['this table change would leave no visible place to type', 'tableCaretUnavailable'],
  ['rows cannot be pasted at this selection', 'rowsPasteUnavailable'],
  [
    'rows cannot be pasted into a table whose rows are inside a content control or custom XML',
    'rowsPasteWrapped',
  ],
  ['selecting a table row is not supported yet', 'selectTableRowUnsupported'],
  ['selecting a table column is not supported yet', 'selectTableColumnUnsupported'],
  ['nothing is above the table for the rows to move past', 'rowsAtTop'],
  ['body rows cannot move above the header rows', 'bodyRowsAboveHeader'],
  [
    'suggesting cannot move these rows below the header rows of the next table; stop suggesting to move them',
    'suggestingBelowHeader',
  ],
  [
    'a merged cell crosses the header rows of the next table, so rows cannot land below them',
    'rowsIntoHeaderMerge',
  ],
  [
    'header rows stay at the top of the table; turn off Repeat as header row to move them',
    'headerRowsStayOnTop',
  ],
  ['nothing is below the table for the rows to move past', 'rowsAtBottom'],
  ['the columns are already at the left edge of the table', 'columnsAtLeft'],
  ['the columns are already at the right edge of the table', 'columnsAtRight'],
  [
    'a merged cell joins these columns to the table edge, so they cannot move this way',
    'columnsMergedToEdge',
  ],
  [
    'a row inside a content control or custom XML prevents moving rows in this table',
    'rowsWrapped',
  ],
  [
    'this table has rows that do not fill its column grid, so its columns cannot move',
    'columnsIrregular',
  ],
  ['suggesting cannot move a table column; stop suggesting to move it', 'columnMoveSuggesting'],
  [
    'suggesting cannot move rows that hold bookmarks, comments, notes, fields, pictures, content controls, nested tables, or tracked changes; stop suggesting to move them',
    'rowMoveSuggesting',
  ],
  ['a row cannot be dropped inside merged cells', 'rowDropInMerge'],
  ['a column cannot be dropped inside merged cells', 'columnDropInMerge'],
  [
    'these rows share merged cells with rows outside the selection; select all the merged rows to move them',
    'rowsSplitMerge',
  ],
] as const)('the table refusal %s is translatable', (reason, key) => {
  expect(localizeDisabledReason(reason, createT(en))).toBe(en.disabledReason[key]);
});

// The undo and indent buttons and the Go To and Bookmark rows show these when disabled. Without an
// entry, a localized editor showed them in English.
test.each([
  ['nothing to undo', 'nothingToUndo'],
  ['nothing to redo', 'nothingToRedo'],
  ['the selection is already at the outermost level', 'outermostLevel'],
  ['the selection cannot indent any further', 'cannotIndentFurther'],
  ['the document already has a table of contents; refresh it instead', 'tocExists'],
  ['there is no refreshable table of contents at the selection', 'noRefreshableToc'],
  ['the document has no table of contents', 'noTocInDocument'],
  ['the editor cannot refresh this table of contents', 'tocNotRefreshable'],
  ['the first page number must be a whole number from 0 to 9999', 'pageNumberStart'],
  ['the page number format is not supported', 'pageNumberFormat'],
  ['this section holds no paragraph to address it by', 'sectionUnaddressable'],
  ['the paragraph is not a numbered list item', 'listNotNumbered'],
  ['select one list item to change its numbering', 'listOneItem'],
  ['a later item of the list is locked', 'listItemLocked'],
  ['the list already starts at that value here', 'listRestartNoOp'],
  ['the numbering of a heading style cannot restart at one paragraph', 'listRestartHeading'],
  ['the start value must be a whole number from 0 to 9999', 'listRestartValue'],
  ['no earlier numbered list to continue', 'listContinueNone'],
  ['only the first item of a list can continue an earlier list', 'listContinueFirstItem'],
  ['no Go To view is registered', 'noGoToView'],
  ['no bookmark dialog is registered', 'noBookmarkDialog'],
] as const)('the chrome refusal "%s" is translatable', (reason, key) => {
  expect(localizeDisabledReason(reason, createT(en))).toBe(en.disabledReason[key]);
});

test('the compare documents collaboration refusal is translatable', () => {
  const reason = 'documents cannot be compared while a collaboration session is attached';
  expect(localizeDisabledReason(reason, createT(en))).toBe(
    'Compare documents is not available in a shared editing session.'
  );
});

describe('the Format shape refusals are translatable', () => {
  const t = createT(en);
  test.each([
    ['this drawing has no fill or outline to set', en.shape.errors.noShape],
    ['the shape has no solid fill to change; set a color', en.shape.errors.noSolidFill],
    [
      'the shapes in this group have different fills; pick a color to set them all',
      en.shape.errors.mixedFill,
    ],
    ['a legacy shape has no transparency', en.shape.errors.legacyTransparency],
    ['the fill or outline value is out of range', en.shape.errors.outOfRange],
    ['stale drawing selection', en.shape.errors.staleSelection],
    ['shape.pane.errors.width', en.shape.pane.errors.width],
  ])('%s', (reason, expected) => {
    expect(localizeDisabledReason(reason, t)).toBe(expected);
  });
});

test('the indivisible-content store refusal is translatable', () => {
  // Keyed on the engine's `STORE_REJECTION_REASONS['indivisible-content']`, which a paragraph
  // break inside an inline content control publishes.
  expect(
    localizeDisabledReason(
      'this position is inside content that cannot be divided, such as a content control, a link, or a field',
      createT(en)
    )
  ).toBe(en.disabledReason.indivisibleContent);
});

test('the refusal of a suggested change to a rich simple field is translatable', () => {
  // Keyed on the engine's `TRACKED_SIMPLE_FIELD_REASON`.
  expect(
    localizeDisabledReason(
      'a suggested change cannot remove this field, because its result is more than plain text; switch to editing to change it',
      createT(en)
    )
  ).toBe(en.disabledReason.trackedSimpleField);
});
