// Engine refusals → catalogue keys.
//
// An engine `disabledReason` is chrome a user reads, so it has to reach them in their own
// language. The engine states them in English because it has no locale, and this table is
// where that English becomes a key. A refusal with no entry here renders raw in every
// locale — which nothing else catches, so `disabled-reasons.test.ts` pins the ones that
// name a real limit rather than a diagnostic.

import type { TFunction, TranslationKey } from './index';

export const DISABLED_REASON_KEYS: Readonly<Record<string, TranslationKey>> = Object.freeze({
  'editor is not ready': 'disabledReason.editorNotReady',
  // Keyed on `LOCKED_FORMAT_REASON` in the engine's content-lock admission.
  'this content is locked': 'disabledReason.contentLocked',
  // Keyed on the `indivisible-content` sentence in the engine's `STORE_REJECTION_REASONS`
  // (`command-protection.ts`); the sentences must stay the same.
  'this position is inside content that cannot be divided, such as a content control, a link, or a field':
    'disabledReason.indivisibleContent',
  // Keyed on `DATA_BOUND_REASON` in the engine's `command-protection.ts`.
  'this content is bound to data': 'disabledReason.dataBound',
  // Keyed on `STORE_REJECTION_DETAILS` in the engine's `command-protection.ts`.
  'a suggested deletion cannot remove a content control that holds one end of a bookmark or other range':
    'disabledReason.trackedControlOpenRange',
  'a suggested change cannot remove this field, because its result is more than plain text; switch to editing to change it':
    'disabledReason.trackedSimpleField',
  // Keyed on `LOCKED_PARAGRAPH_FORMAT_REASON` in the engine's
  // `paragraph-format-lock-refusal.ts`; the sentences must stay the same.
  'this content is locked; only alignment, indents, spacing, and line and page breaks can change':
    'disabledReason.lockedParagraphFormat',
  'not wired to an editor command': 'disabledReason.notWired',
  'this document was opened for viewing': 'disabledReason.viewing',
  'the document is open for viewing': 'disabledReason.viewing',
  // Keyed on `COMPARE_COLLABORATION_REASON` in the engine's `compare-documents-state.ts`; the
  // sentences must stay the same.
  'documents cannot be compared while a collaboration session is attached':
    'disabledReason.compareCollaboration',
  // The room sent an update that depends on one still on its way; edits wait until it arrives.
  'collaboration-session-not-ready': 'disabledReason.collaborationWaiting',
  'header/footer lifecycle refused: collaboration-session-not-ready':
    'disabledReason.collaborationWaiting',
  'this document permits editing only as tracked changes': 'disabledReason.trackedOnly',
  'no document is loaded': 'disabledReason.noDocument',
  'no document is open': 'disabledReason.noDocument',
  // Keyed on `CELLS_CHANGED_REASON` in the engine's `delete-cells-chrome.ts`.
  'the selected cells changed': 'disabledReason.selectedCellsChanged',
  'the proofing selection changed': 'disabledReason.proofingSelectionChanged',
  // Keyed on the `TEXT_DRAG_*_REASON` constants in the engine's `surface-text-move.ts`; the
  // sentences must stay the same.
  'dragged text can be dropped only in the part of the document it came from':
    'disabledReason.textDragOtherStory',
  'the dragged text changed before the drop; drag it again': 'disabledReason.textDragStale',
  'the drop target is not editable': 'drop.errors.noTarget',
  'dragged text can move only in the main document text': 'disabledReason.textDragBodyOnly',
  'the selection is too large to move by dragging; cut and paste it instead':
    'disabledReason.textDragTooLarge',
  'this selection cannot move by dragging; cut and paste it instead':
    'disabledReason.textDragUnsupported',
  // Keyed on `CELLS_CANNOT_SHIFT_REASON` in the engine's `table-delete-cells-plan.ts` and
  // `SUGGESTING_CELL_SHIFT_REFUSAL` in `surface-suggesting-structure.ts`; keep the sentences.
  'these cells cannot shift, because a merged cell or an uneven row is in the way':
    'disabledReason.cellsCannotShift',
  'suggesting cannot shift cells; stop suggesting to shift them, or delete whole rows or columns':
    'disabledReason.suggestingCellShift',
  'the document has no review authors': 'disabledReason.noReviewAuthors',
  // Keyed on `NO_HYPHENATION_PROVIDER_REASON` in the engine's `hyphenation-chrome.ts`; the
  // sentences must stay the same.
  'automatic hyphenation needs the hyphenation module, which is not installed':
    'disabledReason.noHyphenationProvider',
  // Keyed on `SUGGESTING_AUTHOR_REASON` in the engine's opening-editing-mode lane; the two
  // must stay the same sentence or the Suggesting menu item explains itself in English only.
  'suggesting mode needs an author; configure author before enabling it':
    'disabledReason.suggestingNeedsAuthor',
  'no content control at the selection': 'disabledReason.noContentControl',
  // Keyed on `NO_COPIED_FORMATTING` in the engine's format-painter lane; the two must stay
  // the same sentence or the refusal reaches every locale in English.
  'no formatting has been copied': 'disabledReason.noCopiedFormatting',
  // Keyed on `SHARED_HISTORY_REFUSAL` in the engine's `surface-remote-caret.ts`; the sentences
  // must stay the same.
  'another participant edited this content, so it cannot be undone':
    'disabledReason.sharedUndoRefused',
  'there is nothing at the selection to copy': 'disabledReason.nothingToCopyFormatting',
  'the selection has nothing to paint': 'disabledReason.nothingToPaint',
  'no drawing is selected': 'disabledReason.noDrawing',
  // Keyed on `GROUP_MEMBER_REASON` and `GROUP_MEMBER_PROPERTIES_REASON` in the engine's
  // `group-member-selection.ts`; the sentences must stay the same.
  'a shape inside a group does not move or resize on its own; press Escape to select the group':
    'disabledReason.groupMemberMove',
  'a shape inside a group takes its wrap, alt text, and properties from the group; press Escape to select the group':
    'disabledReason.groupMemberProperties',
  'the drawing is locked': 'disabledReason.drawingLocked',
  // Keyed on `TURNED_SHAPE_RESIZE_REASON` in the engine's `image-state-rules.ts`.
  'a turned shape cannot be resized': 'disabledReason.turnedShapeResize',
  'a comment needs a selected range': 'disabledReason.commentSelection',
  // Keyed on `NO_COMMENT_DRAFT_VIEW` in the engine's comment draft chrome.
  'no comment draft view is registered': 'disabledReason.noCommentDraftView',
  // Keyed on `NO_LINK_VIEW` in the engine's link chrome.
  'no link view is registered': 'disabledReason.noLinkView',
  'no Go To view is registered': 'disabledReason.noGoToView',
  'no bookmark dialog is registered': 'disabledReason.noBookmarkDialog',
  'nothing to undo': 'disabledReason.nothingToUndo',
  'nothing to redo': 'disabledReason.nothingToRedo',
  'the selection is already at the outermost level': 'disabledReason.outermostLevel',
  'the selection cannot indent any further': 'disabledReason.cannotIndentFurther',
  // Keyed on the refusals in the engine's `page-numbering-command.ts`; the sentences must stay
  // the same.
  'the first page number must be a whole number from 0 to 9999': 'disabledReason.pageNumberStart',
  'the page number format is not supported': 'disabledReason.pageNumberFormat',
  'this section holds no paragraph to address it by': 'disabledReason.sectionUnaddressable',
  // Keyed on the refusals in the engine's `surface-list-restart.ts`; the sentences must stay
  // the same.
  'the paragraph is not a numbered list item': 'disabledReason.listNotNumbered',
  'select one list item to change its numbering': 'disabledReason.listOneItem',
  'a later item of the list is locked': 'disabledReason.listItemLocked',
  'the list already starts at that value here': 'disabledReason.listRestartNoOp',
  'the numbering of a heading style cannot restart at one paragraph':
    'disabledReason.listRestartHeading',
  'the start value must be a whole number from 0 to 9999': 'disabledReason.listRestartValue',
  'no earlier numbered list to continue': 'disabledReason.listContinueNone',
  'only the first item of a list can continue an earlier list':
    'disabledReason.listContinueFirstItem',
  'a continued list cannot number the item below the next number of the earlier list':
    'disabledReason.listContinueValue',
  'the next number of the earlier list is not known here': 'disabledReason.listContinueUnknown',
  'past 9999, the list continues only at the next number of the earlier list':
    'disabledReason.listContinueNextOnly',
  // Sentences earlier releases gave; hosts that override their keys keep working.
  // Earlier releases refused paragraph formatting inside a data-bound control with this one.
  'this content is bound to data and cannot change': 'disabledReason.boundParagraphFormat',
  // Keyed on `TABLE_LOCKED_REASON` in the engine's `table-command-refusal.ts`; the sentences must
  // stay the same.
  'a locked content control is in this part of the table': 'disabledReason.tableLockedControl',
  'cell merge is not supported yet': 'disabledReason.mergeUnsupported',
  'cell split is not supported yet': 'disabledReason.splitUnsupported',
  // Keyed on the cell merge and split refusals in the engine's `table-cell-structure-plan.ts`
  // and `table-command-plan.ts`; the sentences must stay the same.
  'select two or more cells that form a rectangle to merge them':
    'disabledReason.mergeNeedsRectangle',
  'select two or more cells to merge them': 'disabledReason.mergeNeedsSelection',
  'select one cell to split it': 'disabledReason.splitNeedsOneCell',
  'a merged cell splits only into a number of rows that divides its rows':
    'disabledReason.splitRowsNotDivisor',
  'the cell is too narrow to split into that many columns': 'disabledReason.cellTooNarrow',
  'this table has no column grid, so the cell splits only into a divisor of its columns':
    'disabledReason.splitNeedsGrid',
  'the cells have a tracked change; accept or reject it first': 'disabledReason.cellHasRevision',
  'suggesting cannot merge or split cells; stop suggesting to change the table structure':
    'disabledReason.cellStructureSuggesting',
  'suggesting cannot insert or delete a column inside a merged cell; stop suggesting to change it':
    'disabledReason.mergedColumnSuggesting',
  // Keyed on `SUGGESTING_TABLE_MOVE_REFUSAL` in the engine's `surface-suggesting-structure.ts`;
  // the sentence must stay the same.
  'suggesting cannot move a table; stop suggesting to move it':
    'disabledReason.tableMoveSuggesting',
  // Keyed on the row and column move refusals in the engine's `table-move-plan.ts`; the
  // sentences must stay the same.
  'nothing is above the table for the rows to move past': 'disabledReason.rowsAtTop',
  // Keyed on `HEADER_ROW_START_REASON` and `HEADER_ROW_MERGED_REASON` in the engine's
  // `table-header-rows.ts`, and on `SUGGESTING_HEADER_ROW_REFUSAL` in
  // `surface-suggesting-structure.ts`; keep the sentences.
  'header rows must start at the first row of the table': 'disabledReason.headerRowsAtTop',
  'a merged cell from a header row keeps these rows in the header rows':
    'disabledReason.headerRowsMerged',
  'suggesting cannot change header rows; stop suggesting to change them':
    'disabledReason.headerRowSuggesting',
  'nothing is below the table for the rows to move past': 'disabledReason.rowsAtBottom',
  'body rows cannot move above the header rows': 'disabledReason.bodyRowsAboveHeader',
  'suggesting cannot move these rows below the header rows of the next table; stop suggesting to move them':
    'disabledReason.suggestingBelowHeader',
  'a merged cell crosses the header rows of the next table, so rows cannot land below them':
    'disabledReason.rowsIntoHeaderMerge',
  'header rows stay at the top of the table; turn off Repeat as header row to move them':
    'disabledReason.headerRowsStayOnTop',
  'the columns are already at the left edge of the table': 'disabledReason.columnsAtLeft',
  'the columns are already at the right edge of the table': 'disabledReason.columnsAtRight',
  'a merged cell joins these columns to the table edge, so they cannot move this way':
    'disabledReason.columnsMergedToEdge',
  // Keyed on the table step refusals in the engine's `surface-table-keyboard-move.ts`.
  'the table is already at the top': 'disabledReason.tableAtTop',
  'the table is already at the bottom; a paragraph must stay after it':
    'disabledReason.tableAtBottom',
  'a row or cell inside a content control or custom XML prevents this table change':
    'disabledReason.tablePartWrapped',
  'a row inside a content control or custom XML prevents moving rows in this table':
    'disabledReason.rowsWrapped',
  'rows cannot be pasted at this selection': 'disabledReason.rowsPasteUnavailable',
  'rows cannot be pasted into a table whose rows are inside a content control or custom XML':
    'disabledReason.rowsPasteWrapped',
  'this table has rows inside a content control, so its rows cannot move':
    'disabledReason.rowsWrapped',
  // Keyed on `SUGGESTING_WRAPPED_ROWS_DELETION` in the engine's `table-command-refusal.ts`.
  'a row inside a content control or custom XML prevents tracked table deletion':
    'disabledReason.tableDeleteWrapped',
  'this table has rows inside a content control, so suggesting cannot delete it':
    'disabledReason.tableDeleteWrapped',
  'this table has rows that do not fill its column grid, so its columns cannot move':
    'disabledReason.columnsIrregular',
  'suggesting cannot move a table column; stop suggesting to move it':
    'disabledReason.columnMoveSuggesting',
  'suggesting cannot move rows that hold bookmarks, comments, notes, fields, pictures, content controls, nested tables, or tracked changes; stop suggesting to move them':
    'disabledReason.rowMoveSuggesting',
  'a row cannot be dropped inside merged cells': 'disabledReason.rowDropInMerge',
  'a column cannot be dropped inside merged cells': 'disabledReason.columnDropInMerge',
  'these rows share merged cells with rows outside the selection; select all the merged rows to move them':
    'disabledReason.rowsSplitMerge',
  // Keyed on the `selectTableRegion` refusals in the engine's `table-select-plan.ts` and
  // `docx-editor-support.ts`, which name the region they refuse.
  'selecting a table row is not supported yet': 'disabledReason.selectTableRowUnsupported',
  'selecting a table column is not supported yet': 'disabledReason.selectTableColumnUnsupported',
  'this table uses a legacy horizontal merge the editor cannot change':
    'disabledReason.legacyMerge',
  'this table change would leave no visible place to type': 'disabledReason.tableCaretUnavailable',
  'this table has a cell the editor cannot place in the grid':
    'disabledReason.tableGridUnplaceable',
  'image changes are not supported in suggesting mode': 'disabledReason.imageSuggesting',
  'this picture cannot be replaced as a tracked change': 'disabledReason.imageTrackedReplace',
  // Keyed on `REMOVES_FIELD_OBJECT` in the engine's `text-target.ts`.
  'the field also holds an object, such as a picture; edit the field instead':
    'disabledReason.replaceFieldObject',
  // Keyed on the equation lane's `can` refusals, which the equation popover shows.
  'compact linear editing cannot preserve this equation source formatting':
    'disabledReason.equationSourceFormatting',
  // Keyed on `NO_LINEAR_FORM_EQUATION_REFUSAL` in the engine's equation lane.
  'compact linear text cannot spell this equation': 'disabledReason.equationNoLinearForm',
  // Keyed on the matrix refusals in `surface-equation-compact-reasons.ts`.
  'compact linear text cannot spell the properties of this matrix': 'disabledReason.equationMatrix',
  'compact linear text spells a delimiter only as one fence pair around a matrix':
    'disabledReason.equationMatrixDelimiter',
  'compact linear text spells only (), [], ||, and ‖‖ around a matrix':
    'disabledReason.equationMatrixFence',
  'compact linear text cannot spell the text of a matrix cell': 'disabledReason.equationMatrixCell',
  'compact linear text cannot spell text that starts a matrix':
    'disabledReason.equationMatrixNotationText',
  'every row of a matrix needs the same number of cells': 'disabledReason.equationMatrixRagged',
  // Keyed on `COMPACT_SYNTAX_REFUSAL`: the popover's own text already says to check the syntax.
  'the linear text is not a valid equation': 'equationPopup.refused',
  'the linear text is too large for one equation': 'disabledReason.equationTooLarge',
  'the linear text is longer than 512 characters': 'disabledReason.equationTextTooLong',
  'a matrix can have at most 64 rows and 64 columns': 'disabledReason.equationMatrixTooLarge',
  'this equation is too large to edit as compact linear text':
    'disabledReason.equationTooLargeToEdit',
  'equation replacement is not supported in suggesting mode': 'disabledReason.equationSuggesting',
  'in suggesting mode, remove the whole equation block rather than one equation':
    'disabledReason.equationSuggestingDisplay',
  // Keyed on `PICTURE_SELECTED_INSERT_REASON` in the engine's image lane.
  'in suggesting mode, a picture cannot be inserted while a drawing is selected; place the caret in text to insert a picture':
    'disabledReason.pictureSelected',
  // Keyed on `INSERT_POSITION_REASON`, `INSERT_FIELD_RESULT_REASON`, and `INSERT_TABLE_REASON`
  // in the engine's `image-byte-command-gates.ts`; the sentences must stay the same.
  "a picture cannot go inside another author's suggestion here; move the caret out of the link or content control":
    'disabledReason.pictureInsertForeign',
  'a picture cannot be inserted here; move the caret': 'disabledReason.pictureInsertRefused',
  'tracked changes need a non-empty author': 'disabledReason.trackedAuthor',
  // Keyed on `STORE_REJECTION_REASONS` in the engine's `command-protection.ts`.
  'this edit touches a tracked change that cannot be changed here':
    'disabledReason.revisionUnsupported',
  'this edit would exceed a size or nesting limit': 'disabledReason.editLimit',
  'this content control is deleted as a tracked change': 'disabledReason.deletedContentControl',
  // Keyed on `TOC_READ_ONLY_REFUSAL` and `TOC_BLOCK_REFUSAL` in `surface-toc-ranges.ts`.
  'the table of contents is generated and read-only': 'disabledReason.tocReadOnly',
  'this would land inside the table of contents; add a paragraph after this line first':
    'disabledReason.tocBlock',
  // Keyed on the refusals in the engine's `surface-field-update.ts`.
  'there is no field to update at the selection': 'disabledReason.noFieldAtSelection',
  'the document has no field to update': 'disabledReason.noFieldInDocument',
  'the editor cannot compute the result of this field': 'disabledReason.fieldNotComputable',
  'the editor cannot find the bookmark for this field': 'disabledReason.fieldBookmarkMissing',
  'the field is in protected content': 'disabledReason.fieldProtected',
  'the field is locked against updates': 'disabledReason.fieldLocked',
  'fields cannot be updated while suggesting; turn off suggesting to update them':
    'disabledReason.fieldUpdateSuggesting',
  // Keyed on `STALE_CARET_REFUSAL` in the engine's `surface-committed-caret.ts`.
  'the caret is no longer in the document; place it again': 'disabledReason.staleCaret',
  // Keyed on `INVALID_PICTURE_REASON` and `INVALID_PREVIEW_REASON` in `editor-point-target.ts`.
  'the picture is not a valid image of a supported type': 'disabledReason.pictureInvalid',
  'the preview is not a valid picture of a supported type': 'disabledReason.previewInvalid',
  'a picture cannot go here; move the caret away from the field or note reference':
    'disabledReason.pictureInsertPosition',
  'a picture cannot be inserted inside a field result; place the caret outside the field':
    'disabledReason.pictureInsertFieldResult',
  'a picture cannot be inserted inside text in a table cell; move the caret to the start or end of the cell text':
    'disabledReason.pictureInsertTableCell',
  // Keyed on `INSERT_PROMPT_REASON` in `image-byte-command-gates.ts`.
  'a picture cannot replace placeholder text; select text outside the content control, or type into it first':
    'disabledReason.pictureInsertPlaceholder',
  // Keyed on `MODE_CHANGED_REASON` in the engine's `image-byte-command-gates.ts`.
  'the editing mode changed; run the command again': 'disabledReason.editingModeChanged',
  // Keyed on `FIELD_RESULT_REASON`, `REPLACE_POSITION_REASON`, and `CROWDED_PARAGRAPH_REASON`
  // in `image-byte-command-gates.ts`, and `LINKED_REASON` in `embedded-objects.ts`.
  'suggesting mode cannot propose a replacement inside a field result':
    'disabledReason.replaceFieldResult',
  'suggesting mode cannot propose the replacement at this position':
    'disabledReason.replacePosition',
  'suggesting mode cannot propose a replacement in a paragraph this large, with more than 128 pictures and objects or too much content; replace it in editing mode':
    'disabledReason.replaceCrowded',
  'a linked object keeps its external target and cannot be replaced': 'disabledReason.objectLinked',
  // Keyed on the object replacement reasons in `embedded-objects.ts`, and the composition
  // refusal in `image-byte-command-gates.ts`.
  'this embedded object has no position of its own in the text, so suggesting mode cannot propose its replacement':
    'disabledReason.replaceNoPosition',
  'a picture content control holds one picture, so suggesting mode cannot propose a replacement':
    'disabledReason.replacePictureControl',
  'an object in this part cannot take a new data part': 'disabledReason.objectOwner',
  'the markup of this embedded object is too large or too deeply nested to rewrite':
    'disabledReason.objectTooLarge',
  'this embedded object refers to an external or missing part, so suggesting mode cannot propose a copy of it':
    'disabledReason.replaceUnresolved',
  'the package has no free name for a new data part': 'disabledReason.objectNoPartName',
  'the relationships of the part that holds this object cannot be written':
    'disabledReason.objectRelationships',
  'this embedded object has no preview and data to replace': 'disabledReason.objectNoParts',
  'this embedded object is a tracked deletion': 'disabledReason.objectTrackedDeletion',
  'text is being composed; try again after it ends': 'disabledReason.textComposing',
  // Keyed on `MOVE_SOURCE_REASON` and `MOVE_DESTINATION_REASON` in `embedded-objects.ts`.
  'this embedded object is the source of a tracked move': 'disabledReason.objectMoveSource',
  'suggesting mode cannot propose a replacement inside a tracked move; replace it in editing mode':
    'disabledReason.replaceMoveDestination',
  'the insert target is stale; insert the image again': 'imageInsert.errors.staleTarget',
  'the insert target story is no longer active': 'imageInsert.errors.staleTarget',
  'the insert target is no longer attached': 'imageInsert.errors.staleTarget',
  // Keyed on `CHART_DRAWING_REASON` in the engine's image lane (`image-state-rules.ts`).
  'this drawing is a chart; only delete applies, and it removes the whole chart':
    'disabledReason.chartDrawing',
  // Keyed on `CHART_FRAME_REASON` in the engine's image lane (`image-state-rules.ts`).
  'this drawing is a chart; only its size, position, wrap and alt text change':
    'disabledReason.chartFrame',
  // Keyed on `DIAGRAM_FRAME_REASON` in the engine's image lane (`image-state-rules.ts`).
  'this drawing is a diagram; only its size, position, wrap and alt text change':
    'disabledReason.diagramFrame',
  // Keyed on `PICTURE_CONTENT_REASON` in the engine's image lane (`image-state-rules.ts`).
  'this picture stands in for other content; only its size, position, wrap and alt text change':
    'disabledReason.pictureContent',
  // Keyed on `PICTURE_TRANSFORM_REASON` in the engine's image lane (`image-state-rules.ts`).
  'this picture cannot be turned or flipped': 'disabledReason.pictureTransform',
  // Keyed on `DIAGRAM_RESCALE_REFUSAL` in the engine's diagram lane (`tree-op-diagram-drawing.ts`).
  'this diagram cannot be resized: its saved drawing is shared or cannot scale to that size':
    'disabledReason.diagramRescale',
  // The engine no longer gives this reason, nor the three below about a drawing outside the body
  // text, a linked text box and a drawing with missing data. The keys stay for hosts that translate them.
  'a chart can be copied, cut or pasted only on its own, not with other content':
    'disabledReason.chartClipboard',
  // Keyed on `CHART_CLIPBOARD_STALE_REASON` in the engine's chart clipboard
  // (`chart-clipboard.ts`).
  'the copied chart is no longer available; copy the chart again':
    'disabledReason.chartClipboardStale',
  // Keyed on the `DRAWING_CLIPBOARD_*_REASON`, `DRAWING_PASTE_CELLS_REASON` and
  // `GROUP_MEMBER_CLIPBOARD_REASON` sentences in the engine's drawing clipboard
  // (`surface-drawing-clipboard.ts`).
  'a drawing can be copied, cut, or pasted only in the body text':
    'disabledReason.drawingClipboardStory',
  'a shape inside a group is cut with its group; press Escape to select the group':
    'disabledReason.groupMemberClipboard',
  'a linked text box cannot be copied': 'disabledReason.linkedTextBoxClipboard',
  'this drawing links to data that is missing from the document':
    'disabledReason.drawingClipboardParts',
  'this drawing is too large to paste outside the tab that copied it':
    'disabledReason.drawingClipboardSize',
  'this selection cannot be pasted as a tracked change': 'disabledReason.untrackablePaste',
  'place the caret in the text to paste a drawing': 'disabledReason.drawingPasteCells',
  'this drawing cannot be pasted here': 'disabledReason.drawingPasteFailed',
  // Keyed on the paste-target reasons in the engine's drawing clipboard lane.
  'this shape has no text to paste into; place the caret in the text to paste':
    'disabledReason.shapePasteText',
  'the text in this text box cannot be edited; place the caret in the text to paste':
    'disabledReason.textBoxPaste',
  'text cannot be pasted into a shape inside a group; press Escape to select the group':
    'disabledReason.groupMemberPaste',
  'text cannot be pasted into a linked text box; place the caret in the text to paste':
    'disabledReason.linkedTextBoxPaste',
  'deleting this shape as a suggestion would break a text box link or reference':
    'disabledReason.groupMemberReference',
  'this object cannot go inside a text box; paste it in the document body':
    'disabledReason.textBoxPicturePaste',
  'invalid table chrome value': 'disabledReason.invalidValue',
  'invalid value for toolbar command': 'disabledReason.invalidValue',
  'unsupported table command': 'disabledReason.unavailable',
  // Scope refusals. Each names a story limit the engine really enforces, so each is chrome the
  // user reads — and each rendered as raw English in every locale until it was listed here.
  'a section break can only be inserted in the editable document body':
    'disabledReason.bodyOnlySectionBreak',
  'a page break can only be inserted in the editable document body':
    'disabledReason.bodyOnlyPageBreak',
  'a table of contents can only be inserted in the editable document body':
    'disabledReason.bodyOnlyToc',
  'the document already has a table of contents; refresh it instead': 'disabledReason.tocExists',
  'there is no refreshable table of contents at the selection': 'disabledReason.noRefreshableToc',
  'the document has no table of contents': 'disabledReason.noTocInDocument',
  'the editor cannot refresh this table of contents': 'disabledReason.tocNotRefreshable',
  'insertNote requires body scope': 'disabledReason.bodyOnlyNote',
  'insertPageField requires an open header or footer scope':
    'disabledReason.furnitureOnlyPageField',
  // A section holds one record of a pending change to its settings, so a suggested break that
  // needs its own waits for that decision.
  'a section break cannot be suggested before a section with another pending change; accept or reject that change first':
    'disabledReason.pendingSectionChange',
  'a section break cannot be inserted inside a table cell': 'disabledReason.tableCellSectionBreak',
  // A page break below the first table row splits the table, which has no tracked form.
  'a page break below the first table row splits the table, which cannot be suggested; turn off suggesting to insert it':
    'disabledReason.suggestingTablePageBreak',
  // Deliberately NOT the store's `locked` / `bound` enums. Those are shared by every op —
  // `locked` covers a locked CONTROL whose content is editable as well as locked content —
  // so one sentence cannot be true of all of them. Each lane says what its own refusal means.
  'a section break cannot change a section that a locked or linked content control holds':
    'disabledReason.lockedSectionBreak',
  'a section break cannot be inserted in locked or linked content':
    'disabledReason.lockedContentBreak',
  // Keyed on the refusals in the engine's `section-break-edits.ts`; the sentences must stay the
  // same.
  'the selection is not at a section break': 'disabledReason.noSectionBreak',
  'a section break in locked or linked content cannot be removed':
    'disabledReason.lockedSectionBreakDelete',
  'a section break with no paragraph after it cannot be removed':
    'disabledReason.sectionBreakBeforeTable',
  'a paragraph cannot be joined into a table while suggesting; turn off suggesting to join it':
    'disabledReason.suggestingTableJoin',
  'a section break type cannot be changed while suggesting; turn off suggesting to change it':
    'disabledReason.suggestingSectionBreakType',
  'section breaks can only be edited in the document body':
    'disabledReason.bodyOnlySectionBreakEdit',
  // Keyed on the bulk review and review navigation refusals in the engine's
  // `docx-editor-review-commands.ts`; the sentences must stay the same.
  'no eligible selected changes to review': 'disabledReason.noReviewChanges',
  'no visible changes to review': 'disabledReason.noReviewChanges',
  'these changes would also resolve changes the filter hides; clear the filter to review them first':
    'disabledReason.reviewHiddenChanges',
  'these changes would also resolve changes the selection leaves out; decide each card':
    'disabledReason.reviewOtherChanges',
  'none of the selected changes can be resolved': 'disabledReason.reviewUnresolvable',
  'some selected changes cannot be resolved': 'disabledReason.reviewSomeUnresolvable',
  'content controls lock every remaining change; remove the locks to decide them':
    'disabledReason.reviewLockedChanges',
  'every remaining change is in a data-bound content control': 'disabledReason.reviewBoundChanges',
  // Keyed on the refusals of the engine's `shape-format-commands.ts`; the sentences must stay
  // the same.
  'this drawing has no fill or outline to set': 'shape.errors.noShape',
  'the shape has no solid fill to change; set a color': 'shape.errors.noSolidFill',
  'the shapes in this group have different fills; pick a color to set them all':
    'shape.errors.mixedFill',
  'a legacy shape has no transparency': 'shape.errors.legacyTransparency',
  'the fill or outline value is out of range': 'shape.errors.outOfRange',
  'stale drawing selection': 'shape.errors.staleSelection',
  // Keyed on `CHART_SUGGESTING_REFUSAL` in the engine's `surface-chart-ops.ts`.
  'chart changes are not supported in suggesting mode': 'chart.errors.suggesting',
});

/**
 * Translate a known engine refusal for adapter chrome.
 *
 * Unknown diagnostics stay exact, so integrations never lose the engine's explanation.
 *
 * @public
 */
export function localizeDisabledReason(reason: string | null, t: TFunction): string | null {
  if (!reason) return null;
  // `Object.hasOwn`, because this is a @public entry point and a plain object answers
  // `constructor` and `toString` from its prototype — truthy values that are not keys.
  const key = Object.prototype.hasOwnProperty.call(DISABLED_REASON_KEYS, reason)
    ? DISABLED_REASON_KEYS[reason]
    : undefined;
  if (key) return t(key);
  // The chart lane and the Format shape pane state their refusals as `chart.errors.*` and
  // `shape.pane.errors.*` keys, which name themselves.
  return /^(chart\.errors|shape\.pane\.errors)\.[a-zA-Z]+$/.test(reason)
    ? t(reason as TranslationKey)
    : reason;
}
