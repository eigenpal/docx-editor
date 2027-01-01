// Development only. Call the typed owner directly. Never import this directory from packages/.
interface Read {
  question: string;
  owner: `${'store' | 'binding' | 'layout' | 'output' | 'editor'}/${string}.ts#${string}`;
  /** A change to any input requires a new answer unless the owner proves equality. */
  inputs: string;
  lifetime: string;
  work: string;
  /** Paths in one isolated read trial. */
  counters?: readonly string[];
  /** Action-level observations, separate from the isolated read trial. */
  actionCounters?: readonly string[];
  /** Visits to the published page, order, and body block arrays during one editor action. */
  pageCounters?: readonly string[];
  test: `${string}/__tests__/${string}.test.ts`;
}

// Paths start at packages/core/src. This inventory describes the existing engine.
// The read benchmark and the action checks use distinct counter scopes.
export const reads = {
  'store.elementNames': {
    question: 'Can a parsed part contain any of the requested elements?',
    owner: 'store/package/ooxml-read-metadata.ts#readOmitsElements',
    inputs: 'A complete part read and the requested local names across all namespaces',
    lifetime:
      'The frozen root, including paragraph ID normalization. Repairs and edits need a new search.',
    work: 'Up to 256 names per part. Check the requested names before searching for drawings, comment anchors, bound controls, or revisions.',
    test: 'store/__tests__/validation-path-ids.test.ts',
  },
  'store.blockFacts': {
    question: 'Which content, fonts and text does a block hold?',
    owner: 'store/package/paragraph-content-flags.ts#knownToOmit',
    inputs:
      'Each paragraph, table row, table, content control, note and story as the XML reader closes it',
    lifetime:
      'The immutable node owns the answer. An edit replaces the nodes above it, and those have no answer: ask their children.',
    work: 'No walk. Read the answers with knownToOmit, knownFontDeclarations and knownTextLength.',
    test: 'store/__tests__/block-facts.test.ts',
  },
  'layout.paragraphStyleReference': {
    question: 'Which style applies to this paragraph before direct formatting?',
    owner: 'layout/paragraph-style-base.ts#paragraphStyleReference',
    inputs: 'Paragraph properties and the style cascade',
    lifetime:
      'The cascade owns the style base. Unresolved references retain their requested ID when there is no default.',
    work: 'Read direct style references. Reuse inherited list state per defined style and the last content fonts per cell context.',
    test: 'layout/__tests__/paragraph-style-base.test.ts',
  },
  'store.node': {
    question: 'Where is a node in one part?',
    owner: 'store/package/ooxml-edit.ts#findNode',
    inputs: 'Part root and node ID',
    lifetime: 'The current root owns the index. An edit can move it to the next root.',
    work: 'Complete index builds and node visits',
    counters: ['toc.indexBuilds', 'toc.indexVisits'],
    actionCounters: ['indexBuilds', 'indexVisits'],
    test: 'store/__tests__/ooxml-edit-index.test.ts',
  },
  'store.chartPointColors': {
    question: 'Which colors apply to the slices of this pie or doughnut chart?',
    owner: 'store/package/chart-edit/format.ts#readChartFormat',
    inputs: 'The categories and the point overrides of the first series',
    lifetime: 'One format read. Keep at most one entry per explicit point index.',
    work: 'Child reads per point, including unsorted entries and duplicate indices',
    test: 'store/package/chart-edit/__tests__/chart-point-colors.test.ts',
  },
  'store.blockScan': {
    question: 'What do the save passes need to know about one paragraph or table row?',
    owner: 'store/package/block-scan-summary.ts#blockScanSummary',
    inputs: 'The immutable paragraph or row',
    lifetime:
      'While the block is reachable. A row around an edit gets a new scan, which can reuse the answers of nested blocks that the edit kept. Small plain blocks of one size share one answer, which stays: at most 4096, without nodes.',
    // The cell save checks measure this read in two table shapes. The tests of 'the scan after an
    // edit' cover the others.
    work: 'Element child reads. After an edit, the edited block and each row around it are scanned again. Each scan can read 1024 nodes before it reuses nested paragraphs. It always reads its content outside nested blocks, and each mc:Fallback that it meets, in full. The total has no fixed limit.',
    test: 'store/package/__tests__/block-scan-summary.test.ts',
  },
  'store.markup': {
    question: 'What markup does one document part save as?',
    owner: 'store/package/ooxml-serialize-steps.ts#serializeOoxmlPartSteps',
    inputs: 'The part root, and the prefixes and bindings around each outermost paragraph or row',
    lifetime:
      'Each outermost paragraph or row keeps its bytes. An edit inside a row drops them all. One part also keeps up to 512 escaped leaves by frozen attributes and name.',
    work: 'Element visits by save step, namespace walks included',
    test: 'store/package/__tests__/serialize-block-steps.test.ts',
  },
  'store.save': {
    question: 'Which bytes does the package save as?',
    owner: 'store/package/ooxml-package.ts#writeOoxmlPackageSteps',
    inputs: 'The immutable package',
    lifetime: 'One save. The read owners keep their own answers.',
    work: 'All element visits of one save, and otherVisits outside store.blockScan and store.markup',
    test: 'store/package/__tests__/serialize-block-steps.test.ts',
  },
  'store.bookmarkPairs': {
    question: 'Which bookmark marker pairs does one part hold, including duplicate names?',
    owner: 'store/package/bookmark-list.ts#listBookmarkPairs',
    inputs: 'Part root and field mode',
    lifetime:
      'Eight recent roots per field mode. A root that only lost pairs of a w:id whose markers alternate and all pair derives its list from the earlier scan.',
    work: 'Complete pair scans, counted by bookmarkPairScanTestRecorder',
    test: 'store/__tests__/bookmark-pair-removal.test.ts',
  },
  'store.editingRange': {
    question: 'Does an exception for everyone cover this text edit?',
    owner: 'store/store/editing-ranges.ts#editingRange',
    inputs: 'Main part root, paragraph id, start offset, and end offset',
    lifetime: 'Four recent immutable roots. Reuse the last selection result for each root.',
    work: 'One marker walk per root. Documents with fields also use the shared field index. Repeated toolbar queries reuse the same interval.',
    test: 'store/__tests__/editing-range-reads.test.ts',
  },
  'store.noteDefinitions': {
    question: 'Which footnote or endnote does a reference in a copied or pasted fragment name?',
    owner: 'store/store/clipboard-fragment-closure.ts#noteDefinitionLookup',
    inputs: 'The notes parts of one immutable package, and the canonical note ID',
    lifetime: 'One copy or paste. The first definition of a duplicate ID counts.',
    work: 'At most one read of each definition ID. A lookup stops at its match. An ID with no definition reads the rest of the part.',
    test: 'editor/__tests__/clipboard-copy-notes.test.ts',
  },
  'editor.copiedRange': {
    question: 'Does the last formatted range still describe the selection?',
    owner: 'editor/clipboard-copy-payload.ts#createRangeCopyBuilder',
    inputs:
      'Immutable package, field result mode, paragraph and block coverage, offsets and final mark',
    lifetime: 'One completed large range per surface, up to 33,554,432 UTF-16 units',
    work: 'A repeat serializes no XML. A different range or package builds a fresh fragment.',
    test: 'editor/__tests__/clipboard-copy-work.test.ts',
  },
  'store.clipboardTable': {
    question: 'Does this copied table need stripping or marker checks?',
    owner: 'store/store/clipboard-deferral-policy.ts#needsClipboardScan',
    inputs: 'A complete immutable table from the clipboard policy scan',
    lifetime: 'The table identity. A partial copy or an edit creates a different table.',
    work: 'A completed check can exclude whole tables from subsequent marker walks.',
    test: 'store/__tests__/clipboard-policy-steps.test.ts',
  },
  'editor.tablePreview': {
    question: 'Which completed table row ends the previous view after one cell edit?',
    owner: 'editor/surface-table-preview.ts#tablePreviewPages',
    inputs: 'The last visible row, completed pages, and the edited caret',
    lifetime: 'One interim layout. The pagination pass keeps its original rows.',
    work: 'Check the row boundary and up to four pages for the caret before shifting the later pages.',
    test: 'editor/__tests__/table-paste-preview.test.ts',
  },
  'editor.copiedCellStyles': {
    question: 'What HTML style applies to this copied cell?',
    owner: 'editor/clipboard-html-write-table.ts#renderHtmlTable',
    inputs: 'Column, exact ordered cell properties, table edges and conditional fill',
    lifetime: 'The last cell in each of up to 256 columns of one table',
    work: 'Matching cells share one escaped style. Each cell keeps its own spans and content.',
    test: 'editor/__tests__/clipboard-copy-work.test.ts',
  },
  'editor.copiedRunStyles': {
    question: 'Which formatting does a copied run inherit from its paragraph style?',
    owner: 'editor/clipboard-html-write.ts#interopHtmlSteps',
    inputs:
      'Fragment styles, paragraph style ID, and exact ordered properties outside table style overrides',
    lifetime: 'One HTML build',
    work: 'Inherited run property reads stay constant as the number of runs grows.',
    test: 'editor/__tests__/clipboard-copy-work.test.ts',
  },
  'layout.bodyCopyText': {
    question: 'Which body text can a large copy read directly from the layout?',
    owner: 'layout/field-copy-text.ts#bodyCopyText',
    inputs: 'Layout, paragraph ID, and whether to omit tracked deletions',
    lifetime: 'One layout. Only the proposed text can use deletion markers.',
    work: 'No fallback for contiguous text with line-local deletions',
    test: 'editor/__tests__/clipboard-copy-work.test.ts',
  },
  'editor.copiedNoteDefinitions': {
    question: 'Which footnotes or endnotes can the copied HTML show?',
    owner: 'editor/clipboard-html-write-notes.ts#noteDefinitionsOf',
    inputs: 'One notes part of the copied fragment',
    lifetime:
      'One HTML build. Unlike store.noteDefinitions, it takes only IDs from 1 to 2147483647 and skips separators.',
    work: 'One scan of each notes part, including definitions with no reference',
    test: 'editor/__tests__/clipboard-copy-notes.test.ts',
  },
  'store.paragraphs': {
    question: 'Which paragraph nodes belong to this story root?',
    owner: 'store/package/story-blocks.ts#storyParagraphs',
    inputs: 'The immutable story root',
    lifetime: 'Each call walks the story. Find retains recent lists by root.',
    work: 'Story walks and paragraphs returned, separate from visits to the cached list',
    actionCounters: ['storyWalks', 'walkedParagraphs'],
    test: 'binding/__tests__/document-search.test.ts',
  },
  'store.paragraphContentFlags': {
    question: 'Can a paragraph contain fields, nested stories, or symbol characters?',
    owner: 'store/package/paragraph-content-flags.ts#paragraphContentFlags',
    inputs: 'The paragraph and its descendants, including generic elements',
    lifetime: 'One immutable paragraph. An incomplete scan leaves all readers enabled.',
    work: 'Child reads during LISTNUM, text box, and symbol font discovery after the flag scan',
    test: 'editor/__tests__/content-flag-walk-skips.test.ts',
  },
  'store.relationship': {
    question: 'Which external target or relationship record does this part declare for an ID?',
    owner: 'store/package/relationship-reads.ts#externalTargetOf',
    inputs: 'The external target list, the owner part, and the ID',
    lifetime:
      'From the second read of a list, by weak key. An edit replaces the list. External targets and relationship records each keep at most two generations of 50,000 entries, or of one longer list.',
    work: 'Entries inspected for distinct, repeated, and missing IDs',
    test: 'store/__tests__/relationship-reads.test.ts',
  },
  'store.order': {
    question: 'Which paragraphs belong to the main story of this part in model order?',
    owner: 'store/store/tree-op-blocks.ts#paragraphIdsInDocumentOrder',
    inputs: 'Story blocks, including tables and block controls',
    lifetime: 'Full enumeration on each call',
    work: 'Blocks visited and paragraph IDs returned',
    test: 'store/__tests__/toc-remove.test.ts',
  },
  'store.inferredReplies': {
    question: 'Which comments on the same text can share a thread without creating a cycle?',
    owner: 'store/store/comment-parent-cycles.ts#linkInferredParents',
    inputs: 'Stated parent links and inferred links in comment order',
    lifetime: 'One review queue read. Conflicting links for duplicate IDs use the original walk.',
    work: 'Parent lookups across nested replies and chains of inferred links',
    test: 'store/__tests__/comment-parent-cycles.test.ts',
  },
  'layout.order': {
    question: 'Which body paragraph comes next in logical display order?',
    owner: 'layout/document-order.ts#documentOrder',
    inputs: 'Published layout and ordered body fragments',
    lifetime: 'Per layout. Reuse page order when the paragraph sequence stays equal.',
    work: 'Pages checked and paragraph IDs combined',
    pageCounters: ['displayIds'],
    test: 'editor/__tests__/document-order-reuse.test.ts',
  },
  'layout.bodyPages': {
    question: 'Which pages can the next body layout reuse without note-only sheets?',
    owner: 'layout/previous-body-pages.ts#previousBodyLayout',
    inputs: 'Page list and note-only sheets inserted after body layout',
    lifetime: 'Per immutable page list. A body pass marks its list before the notes pass.',
    work: 'Page entries inspected before a body pass resumes',
    test: 'layout/__tests__/previous-body-pages-mark.test.ts',
  },
  'layout.position': {
    question: 'Where is this paragraph in an immutable order?',
    owner: 'layout/document-order.ts#paragraphIndexIn',
    inputs: 'Immutable paragraph order and paragraph ID',
    lifetime:
      'Body order already has an index. indexPositions builds one on first use for other orders.',
    work: 'Index builds and point lookups',
    test: 'editor/__tests__/document-order-reuse.test.ts',
  },
  'layout.propertyFields': {
    question: 'Does a change to document properties affect this paragraph?',
    owner: 'layout/text-projection-epoch.ts#createStoryProjectionDependencies',
    inputs: 'Paragraph, field instructions, link targets, and document properties',
    lifetime:
      'Reuse the descriptor for the same paragraph node. Read property values at each package revision.',
    work: 'Paragraphs projected to find fields that show a document property',
    test: 'layout/__tests__/text-projection-field-scan.test.ts',
  },
  'layout.lines': {
    question: 'Which lines contain this paragraph?',
    owner: 'layout/paragraph-lines.ts#paragraphLinesFor',
    inputs: 'Layout and paragraph ID',
    lifetime:
      'Per layout. A fragment keeps its paragraph owner by identity. Geometry stays with its placement.',
    work: 'Page traversals and lines returned. An action check also limits the passes over the list after typing in one body paragraph. The page counter covers the first PageUp and PageDown in a layout.',
    pageCounters: ['otherPageVisits'],
    test: 'layout/__tests__/paragraph-lines.test.ts',
  },
  'layout.noteMarkProjection': {
    question:
      'Does the page still have the same body after it displays the final footnote numbers?',
    owner: 'layout/note-reserve-search.ts#recordNoteMarkProjection',
    inputs: 'The immutable body fragments before and after the display text changes',
    lifetime: 'Weak keys for the fragment arrays. The shared identity retains no layout.',
    work: 'Compare the page frames and identities before inspecting individual lines',
    test: 'layout/__tests__/footnote-warm-equals-fresh.test.ts',
  },
  'layout.pageParagraphs': {
    question: 'Which paragraphs supply the lines, text, and drawings on this page?',
    owner: 'layout/story-fragments.ts#pageNamedParagraphs',
    inputs: 'Page, story fragments, and the paragraph IDs on their lines',
    lifetime: 'Per page. Only the exact fragment keeps the proof of a single owner.',
    work: 'Paragraph fragments on the last page and reads of their line lists',
    counters: ['ownership.fragments', 'ownership.lineReads'],
    test: 'layout/__tests__/paragraph-lines.test.ts',
  },
  'layout.anchoredDrawings': {
    question: 'Which floating drawings does this paragraph anchor?',
    owner: 'layout/paragraph-anchored-drawings.ts#anchoredDrawingsOfParagraph',
    inputs: 'Layout, paragraph ID, and whether placement found an anchor for each fragment',
    lifetime:
      'One index per layout, started when placement cannot rule out a drawing. It covers the pages up to the furthest answer.',
    work: 'Pages that draw the paragraph, or its first page and the pages from the end of the index to the answer',
    test: 'editor/__tests__/selected-floating-drawing.test.ts',
  },
  'layout.range': {
    question: 'Which pages can contain part of this selection?',
    owner: 'layout/selection-rects.ts#pagesHoldingRange',
    inputs: 'Layout, ordered selection endpoints and paragraph order index',
    lifetime:
      'Per display order. The first read with another order looks up each paragraph on each page.',
    work: 'Page visits while extending a selection on the last page. The first read with another order also looks up each paragraph on each page once. The page counter does not include those lookups.',
    pageCounters: ['otherPageVisits'],
    test: 'layout/__tests__/range-pages.test.ts',
  },
  'layout.vertical': {
    question: 'Where does the caret land on the next line?',
    owner: 'layout/semantic-caret-navigation.ts#moveVerticalCaret',
    inputs: 'Layout, caret, direction and target horizontal position',
    lifetime: 'A move can populate line and table indexes for this layout.',
    work: 'Page visits on the first vertical move and on later moves',
    pageCounters: ['otherPageVisits'],
    test: 'layout/__tests__/caret-line-boundary-navigation.test.ts',
  },
  'layout.placement': {
    question: 'Which paragraphs have a line in any story, including text boxes?',
    owner: 'layout/paragraph-range-rects.ts#placedParagraphIds',
    inputs: 'Layout, all placed stories and visible text boxes',
    lifetime: 'Per page and layout. Each new layout combines page lists.',
    work: 'Page lists built and IDs combined',
    test: 'editor/__tests__/text-highlights.test.ts',
  },
  'layout.characterWrap': {
    question: 'Can an earlier wrap change the position of its own anchor character?',
    owner: 'layout/character-wrap-seed.ts#characterWrapMayMove',
    inputs: 'Previous wrap pages, current pages and the first changed flow input',
    lifetime: 'One layout pass. Pages completed before the edit keep their wrap.',
    work: 'Short passes over the picture pages. Full passes only when the picture moves',
    test: 'layout/__tests__/page-framed-cycle.test.ts',
  },
  'layout.autofitSpacing': {
    question: 'Does this text need automatic gaps when the table fits its columns?',
    owner: 'layout/autofit-unwrapped-text.ts#automaticAutofitSpacing',
    inputs: 'Current and preceding text, run style, and East Asian spacing settings',
    lifetime: 'One text piece during a table width measurement',
    work: 'Automatic spacing checks inside and between words',
    test: 'layout/__tests__/table-cjk-automatic-spacing.test.ts',
  },
  'layout.autofitParagraphWidths': {
    question: 'How narrow and how wide can this cell paragraph be when the table fits its columns?',
    owner: 'layout/table-autofit-paragraph-cache.ts#cachedParagraphWidths',
    inputs:
      'Paragraph, styles, cell style, revision view, author filter, list, field, and drawing inputs',
    lifetime:
      'The last widths per measurer and paragraph. All markup and the view that hides revisions keep separate widths.',
    work: 'Unchanged cells measured after an edit in one cell, in each revision view',
    test: 'layout/__tests__/table-autofit-view-reuse.test.ts',
  },
  'layout.fieldInstructions': {
    question: 'Which paragraphs fall inside complex field instructions?',
    owner: 'layout/field-instruction-paragraphs.ts#scanFieldInstructionParagraphs',
    inputs: 'Story blocks and their field markers and text',
    lifetime: 'One scan. Each immutable paragraph keeps its marker sequence.',
    work: 'Paragraphs whose children the scan reads on first use, repeat, edit, and restoration',
    test: 'layout/__tests__/field-instruction-reuse.test.ts',
  },
  'layout.fieldCodes': {
    question: 'Can complex field codes cross this block boundary during a jump?',
    owner: 'layout/field-code-reach.ts#fieldCodesCanReach',
    inputs:
      'Flow blocks, position, projected part, styles, numbering, field mode, revisions and authors',
    lifetime:
      'Up to eight views per immutable flow. Reuse boundaries and cell positions across jumps.',
    work: 'Blocks read through the target and field end.',
    test: 'layout/__tests__/field-code-reach.test.ts',
  },
  'layout.fieldCodeHidden': {
    question: 'Does layout leave this jump target out because it lies inside field codes?',
    owner: 'layout/field-code-hidden-target.ts#insideFieldCodesProven',
    inputs:
      'Body or cell flow list, projected part, styles, numbering, field mode, revisions and authors',
    lifetime:
      'One id set per immutable flow list. Read only after field codes can reach the target.',
    work: 'One field-code scan of the flow list with removed paragraphs put back.',
    test: 'layout/__tests__/field-code-hidden-target.test.ts',
  },
  'layout.blocks': {
    question: 'Which blocks of this story does layout place, in order?',
    owner: 'layout/story-roots.ts#storyBlocks',
    inputs: 'Part, revision view, author filter, styles and numbering',
    lifetime: 'Per part and view. A local edit derives the next list from the previous one.',
    work: 'Reads of each body paragraph after the displayed pages, for one text box key. Includes direct body reads by other owners.',
    pageCounters: ['bodyVisits'],
    test: 'layout/__tests__/story-blocks-carry.test.ts',
  },
  'layout.containerFlow': {
    question:
      'Which paragraphs in this container remain visible after a change to paragraph marks?',
    owner: 'layout/container-flow.ts#containerFlow',
    inputs: 'Child list, field mode, revision view, author filter and omitted revisions',
    lifetime: 'At most eight views per immutable child list.',
    work: 'Field navigation and caret placement share one block list for each view.',
    actionCounters: ['containerFlowBuilds'],
    test: 'layout/__tests__/field-code-reach.test.ts',
  },
  'layout.joinedParagraphs': {
    question: 'Which paragraphs does a view show as one paragraph after it removes tracked marks?',
    owner: 'layout/story-roots.ts#mergedFlowBlocks',
    inputs: 'Child list, revision view, author filter, styles, numbering and excluded paragraphs',
    lifetime:
      'One weak node per last paragraph, reused for the same paragraphs in the same order. Outside the body, a group with a field in an absorbed paragraph gets a new node.',
    work: 'Paragraphs broken into lines after typing in one group, with 4 and 16 groups and one editor',
    test: 'editor/__tests__/resolved-view-merge-reuse.test.ts',
  },
  'layout.breaks': {
    question: 'Where should navigation land after leading breaks?',
    owner: 'layout/paragraph-start-page.ts#pastLeadingBreaks',
    inputs: 'Ordered body page list and position',
    lifetime:
      'One cursor per immutable page list. Keep four recent lists with up to 10,000 entries each.',
    work: 'Page passes and number of fragments on the pages read',
    counters: [
      'retentionFallbacks',
      'maxReadsPerPage',
      'totalPageReads',
      'front.pageReads',
      'chain.pageReads',
      'repeat.pageReads',
      'tail.pageReads',
      'front.fragments',
      'chain.fragments',
      'repeat.fragments',
      'tail.fragments',
    ],
    test: 'layout/__tests__/leading-break-reads.test.ts',
  },
  'binding.searchOrder': {
    question: 'Which body paragraphs keep their position in Find?',
    owner: 'binding/body-search-order.ts#captureBodyOrder',
    inputs: 'Story order, direct body children, nested paragraphs, revision and change details',
    lifetime:
      'At most 16,384 leading positions for the active body search. Recheck each adjacent edit.',
    work: 'Story walks and paragraph reads before, inside, and after tables and controls',
    test: 'binding/__tests__/document-search-body-prefix.test.ts',
  },
  'binding.stories': {
    question: 'Which parts contain the body, headers, footers, and notes?',
    owner: 'binding/tree-session.ts#openTreeSessionView',
    inputs: 'Call session.storyParts() on the current package and resolved sections.',
    lifetime: 'One frozen list per current package. A package change replaces the list.',
    work: 'Story part enumerations',
    actionCounters: ['storyParts'],
    test: 'editor/__tests__/bookmark-goto.test.ts',
  },
  'binding.commentEnds': {
    question: 'Where do the comments in the edited paragraph start and end?',
    owner: 'binding/review-patch.ts#patchLocalReviewItems',
    inputs: 'Edited paragraph, its range markers, and the previous review queue',
    lifetime:
      'One update of the local review queue. Missing or repeated markers require a fresh read.',
    work: 'Visits to each marker in the edited paragraph',
    test: 'binding/__tests__/review-patch-comment-ends.test.ts',
  },
  'binding.changedControls': {
    question: 'Did this edit change a content control in the paragraph?',
    owner: 'binding/review-patch.ts#controlsChangedIn',
    inputs: 'Edited paragraph, its position and node ID, and the previous package',
    lifetime: 'One update of the local review queue',
    work: 'Sibling blocks read on the way to the previous paragraph. A paragraph that moved, or an index that cannot tell that its IDs are unique, costs one index of the previous document.',
    test: 'binding/__tests__/review-patch-controls.test.ts',
  },
  'binding.search': {
    question: 'Which visible text matches the query?',
    owner: 'binding/document-search.ts#scanSearchParagraph',
    inputs: 'Stories, paragraph nodes, field mode, query and search options',
    lifetime:
      '32 answers per revision. One active body query across a run of text edits in one paragraph and two recent roots.',
    work: 'Paragraphs read during an edit, refill, Undo and Redo. An early Find refresh and its update share the edited paragraph.',
    actionCounters: ['searchCalls', 'searchBuilds', 'searchVisits'],
    test: 'binding/__tests__/document-search-incremental.test.ts',
  },
  'output.tableRows': {
    question: 'Which painted rows can move to another page?',
    owner: 'output/semantic-paint-table-retention.ts#createMovedTableRows',
    inputs: 'Previous painted pages, new layout pages, and tab leader origin',
    lifetime: 'One paint pass. Capture the old rows before repainting the first body table.',
    work: 'Retained block maps read and moved row elements reused',
    test: 'output/__tests__/paint-input-reads.test.ts',
  },
  'output.movedSheets': {
    question: 'Which painted sheets can move after a page count change?',
    owner: 'output/semantic-paint-moved-sheets.ts#pageMoves',
    inputs: 'Previous painted pages, new layout pages, visible page indexes, and facing pages',
    lifetime: 'One paint pass with unchanged parameters. Each retained page can move once.',
    work: 'Visible sheet comparisons in a viewport. One shared block search in a full paint.',
    test: 'output/__tests__/semantic-paint-moved-sheets.test.ts',
  },
  'output.drawingKeys': {
    question: 'Which image URLs and elements must survive repainting?',
    owner: 'output/semantic-paint-drawings.ts#collectUsedDrawingResourceKeys',
    inputs: 'Materialized pages and all stories on each page',
    lifetime: 'Share keys per immutable page. Skip reconciliation when both caches are empty.',
    work: 'Story reads while collecting drawing keys',
    test: 'output/__tests__/paint-input-reads.test.ts',
  },
  'binding.secondarySearch': {
    question: 'Can Find keep the matches in headers, footers, and notes after a body edit?',
    owner: 'binding/secondary-search-reuse.ts#reusableSecondary',
    inputs:
      'Query, story order, edited paragraph, body change, note references, and part identities',
    lifetime:
      'One active result while the same stories remain in the same order. Fall back when evidence is incomplete.',
    work: 'Check the edited paragraph and its ancestors without searching body siblings or collecting note references again.',
    test: 'binding/__tests__/document-search-secondary-nested.test.ts',
  },
  'editor.chartControls': {
    question: 'Which values and permissions should chart controls show?',
    owner: 'editor/selected-chart.ts#chartControlState',
    inputs: 'Editor, selected chart, current content protection, and editing mode',
    lifetime:
      'Format controls share the selected chart and series count. Data fields, edits, and public queries read fresh data.',
    work: 'Data and format queries for all controls, data edits, and formatting edits',
    test: 'editor/__tests__/chart-commands.test.ts',
  },
  'editor.order': {
    question:
      'Where is a paragraph in editable story order, including paragraphs absent from layout?',
    owner: 'editor/surface-scope.ts#storyParagraphOrder',
    inputs: 'Session and story scope. Use indexPositions on the returned order for positions.',
    lifetime: 'Recent body roots share order. Other stories enumerate on each call.',
    work: 'IDs copied by the session and indexed reads of the warm body order',
    actionCounters: ['warmOrderReads', 'paragraphIds', 'paragraphIdsIn', 'orderBuilds'],
    pageCounters: ['modelIds'],
    test: 'editor/__tests__/paginated-surface.test.ts',
  },
  'editor.text': {
    question: 'What text does a paragraph contain?',
    owner: 'editor/paragraph-text-read.ts#createParagraphTextReads',
    inputs: 'Block ID, story, revision and requested text options',
    lifetime: 'Text depends on the paragraph and the requested projection.',
    work: 'Page visits during a text read by block ID',
    pageCounters: ['otherPageVisits'],
    test: 'editor/__tests__/paragraph-text.test.ts',
  },
  'editor.page': {
    question: 'Which page contains the caret?',
    owner: 'editor/docx-editor-derive.ts#currentPage',
    inputs: 'Surface and page mode',
    lifetime: 'The caret can move within one layout.',
    work: 'Page visits for the caret mode',
    pageCounters: ['otherPageVisits'],
    test: 'editor/__tests__/page-geometry.test.ts',
  },
  'editor.count': {
    question: 'How many pages does the layout contain?',
    owner: 'editor/docx-editor-derive.ts#totalPages',
    inputs: 'Surface and published layout',
    lifetime: 'One count per page list',
    work: 'Page visits for the page count',
    pageCounters: ['otherPageVisits'],
    test: 'editor/__tests__/published-reads.test.ts',
  },
  'editor.geometry': {
    question: 'What are the page and content boxes at 100% zoom?',
    owner: 'editor/docx-editor-zoom.ts#zoomFacadeMembers',
    inputs: 'Mounted surface and page boxes in layout points',
    lifetime: 'Each call converts all page boxes to content pixels.',
    work: 'One visit per requested page',
    pageCounters: ['visitsPerPage'],
    test: 'editor/__tests__/page-geometry.test.ts',
  },
  'editor.selection': {
    question: 'What text range does the host see at the current selection?',
    owner: 'editor/selection-range-read.ts#createSelectionRangeRead',
    inputs: 'Surface, selection, active scope and drawing selection intent',
    lifetime: 'A reused range can still require a check for a selected drawing.',
    work: 'Page visits during host reads and notifications to selection listeners',
    pageCounters: ['otherPageVisits'],
    test: 'editor/__tests__/selection-range-read.test.ts',
  },
  'editor.paragraphFormatting': {
    question: 'Which fragment supplies the formatting of this paragraph?',
    owner: 'editor/surface-formatting-index.ts#paragraphFormattingEntry',
    inputs:
      'Layout, paragraph ID, and the page that opens it when the line read of the caller shows it',
    lifetime: 'Per layout. The entry of a fragment and the reads of a page follow their records.',
    work: 'Page visits from the page that opens the paragraph, or from the first page if unknown',
    test: 'editor/__tests__/surface-formatting-first-page.test.ts',
  },
  'editor.bookmarks': {
    question: 'Which bookmarks exist, and which contain the selection start?',
    owner: 'editor/surface-bookmarks.ts#createSurfaceBookmarks',
    inputs: 'Story parts, active story, and ordered selection start',
    lifetime:
      'A directory per live story list and field mode. The latest selection shares one summary.',
    work: 'Summary list requests including selection membership',
    actionCounters: ['lists'],
    test: 'editor/__tests__/bookmark-commands.test.ts',
  },
  'editor.selectionFields': {
    question: 'Does the selection include a field the editor can update?',
    owner: 'editor/surface-field-update.ts#createFieldUpdates',
    inputs: 'Story, immutable part, paragraph order, selection offsets, field codes and locks',
    lifetime:
      'One interval without candidates per body part. A changed part starts with no interval.',
    work: 'Body order positions read and table of contents checks during selection field queries',
    test: 'editor/__tests__/field-update-selection.test.ts',
  },
  'editor.openingPrefix': {
    question: 'How much of the next opening step does the caret need?',
    owner: 'editor/surface-progressive-open.ts#openingPrefix',
    inputs: 'Previous block limit, projected body blocks, and body caret paragraph',
    lifetime: 'One opening step, with a second check of the target before display',
    work: 'Body blocks read to choose the next limit, including the caret lookup',
    test: 'editor/__tests__/opening-caret-page.test.ts',
  },
  'editor.outsideCell': {
    question: 'Can Tab or a table handle skip the cell lookup for this caret?',
    owner: 'editor/caret-table-candidate.ts#paragraphMaybeInTableCell',
    inputs: 'The part that holds the paragraph, its existing node index, and the paragraph ID',
    lifetime: 'Each call reads at most 65 ancestors. It keeps no answer and builds no index.',
    work: 'Page reads by the cell lookups on the first, repeated, and later Tab outside a table',
    test: 'editor/__tests__/tab-cell-lookup-work.test.ts',
  },
  'editor.toc': {
    question: 'Which covered tables of contents can the first deletion step remove?',
    owner: 'editor/range-toc-removal.ts#coveredTocRemoval',
    inputs: 'Part, covered paragraphs, selectable order and field mode',
    lifetime:
      'Validated removals per part, field view and table of contents. Up to 512 node answers per input for four recent inputs.',
    work: 'Removal plans and removal IDs returned',
    counters: ['toc.plans', 'toc.removed'],
    test: 'editor/__tests__/toc-write-lock-cost.test.ts',
  },
  'editor.nativeCaret': {
    question: 'Where does the browser place the caret after an edit?',
    owner: 'editor/dom-selection.ts#applySelectionToDom',
    inputs: 'Current painted pages, collapsed selection, and caret geometry from the same write',
    lifetime: 'One selection write. Ambiguous positions use the complete search.',
    work: 'Text spans inspected after a paste and after the next key',
    test: 'editor/__tests__/painted-caret-reads.test.ts',
  },
  'editor.paragraphHighlights': {
    question: 'Which mounted pages can show the highlighted paragraphs?',
    owner: 'editor/paragraph-highlights.ts#createParagraphHighlights',
    inputs: 'Current painted pages, published layout, and highlighted paragraph IDs',
    lifetime: 'One repaint. No highlight means no search.',
    work: 'Searches for page content and layout page reads for each selection move',
    test: 'editor/__tests__/paragraph-highlight-pages.test.ts',
  },
  'editor.openingRange': {
    question: 'Which selected paragraphs can supply their text before their pages appear?',
    owner: 'editor/surface-pending-range.ts#pendingRangeTexts',
    inputs: 'Body and styles roots, body order, visible prefix, and selection endpoints',
    lifetime: 'One replacement command for the same body root and selection',
    work: 'Order entries read after indexing, selected paragraph texts, and reuse within the command',
    test: 'editor/__tests__/progressive-range-reads.test.ts',
  },
  'editor.openingCaret': {
    question: 'Which character can the editor delete before the caret page appears?',
    owner: 'editor/surface-pending-range.ts#pendingCaretText',
    inputs: 'Body root, package revision, paragraph ID, and revision visibility',
    lifetime: 'Up to 64 paragraphs per body selection while the inputs stay unchanged',
    work: 'Run checks with indexed offsets, shared style checks, and repeated paragraph reads',
    test: 'editor/__tests__/progressive-caret-reads.test.ts',
  },
  'editor.openingMotion': {
    question: 'Can an arrow collapse this selection before the caret page appears?',
    owner: 'editor/surface-pending-range.ts#pendingLeftToRight',
    inputs: 'Body and styles roots, paragraph ID, and displayed text direction',
    lifetime: 'One motion, with the style check shared by range and caret reads',
    work: 'Style checks shared with earlier commands for the same styles root',
    test: 'editor/__tests__/progressive-caret-reads.test.ts',
  },
  // Also run scripts/bench/read-opening-arrow.test.ts. It checks that both keys reach this
  // owner. `check:reads` does not run it by default.
  'editor.openingArrow': {
    question: 'How far must the editor lay out the document before Left or Right can move?',
    owner: 'editor/surface-progressive-open.ts#openThroughCaret',
    inputs:
      'Published body limit, the body block list of the layout session, the caret paragraph ID, and note layout',
    lifetime: 'One arrow key while the document opens',
    work: 'To choose the limit, in one opening step, read the body block list once from the last published block through the caret block, then the first block left out. Lay out the caret block and its successor. Visible notes, a caret in a later table, a caret near the end, and a step that already went farther can need the complete layout.',
    test: 'editor/__tests__/opening-motion-limit.test.ts',
  },
  'editor.image': {
    question: 'Would the store refuse image insertion at the target?',
    owner: 'editor/docx-editor-images.ts#insertImageDryRunRefusal',
    inputs:
      'Surface, story part, styles root, range, editing mode, collaboration, field mode, explicit target and image command',
    lifetime:
      'One interval and result per immutable body part and styles root. Keep at most eight recent indexes each for hiding styles and bookmark pairs. Always run gateImageCommand.',
    work: 'Body children, bookmark list requests, and edit operations for each picture replacement preview',
    test: 'editor/__tests__/insert-image-range-selection.test.ts',
  },
} as const satisfies Record<string, Read>;
