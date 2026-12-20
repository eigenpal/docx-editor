// Development only. Call the typed owner directly. Never import this directory from packages/.
interface Read {
  question: string;
  owner: `${'store' | 'binding' | 'layout' | 'editor'}/${string}.ts#${string}`;
  /** A change to any input requires a new answer unless the owner proves equality. */
  inputs: string;
  lifetime: string;
  work: string;
  /** Paths in one isolated read trial. */
  counters?: readonly string[];
  /** Action-level observations, separate from the isolated read trial. */
  actionCounters?: readonly string[];
  test: `${string}/__tests__/${string}.test.ts`;
}

// Paths start at packages/core/src. This inventory describes the existing engine.
// The read benchmark and the action checks use distinct counter scopes.
export const reads = {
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
  'store.order': {
    question: 'Which paragraphs belong to the main story of this part in model order?',
    owner: 'store/store/tree-op-blocks.ts#paragraphIdsInDocumentOrder',
    inputs: 'Story blocks, including tables and block controls',
    lifetime: 'Full enumeration on each call',
    work: 'Blocks visited and paragraph IDs returned',
    test: 'store/__tests__/toc-remove.test.ts',
  },
  'layout.order': {
    question: 'Which body paragraph comes next in logical display order?',
    owner: 'layout/document-order.ts#documentOrder',
    inputs: 'Published layout and ordered body fragments',
    lifetime: 'Per layout. Reuse page order when the paragraph sequence stays equal.',
    work: 'Pages checked and paragraph IDs combined',
    test: 'editor/__tests__/document-order-reuse.test.ts',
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
  'layout.lines': {
    question: 'Which lines contain this paragraph?',
    owner: 'layout/paragraph-lines.ts#paragraphLinesFor',
    inputs: 'Layout and paragraph ID',
    lifetime: 'Per layout. Only page numbers can survive a geometry change.',
    work: 'Page traversals and lines returned',
    test: 'layout/__tests__/paragraph-lines.test.ts',
  },
  'layout.placement': {
    question: 'Which paragraphs have a line in any story, including text boxes?',
    owner: 'layout/paragraph-range-rects.ts#placedParagraphIds',
    inputs: 'Layout, all placed stories and visible text boxes',
    lifetime: 'Per page and layout. Each new layout combines page lists.',
    work: 'Page lists built and IDs combined',
    test: 'editor/__tests__/text-highlights.test.ts',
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
  'binding.stories': {
    question: 'Which parts contain the body, headers, footers, and notes?',
    owner: 'binding/tree-session.ts#openTreeSessionView',
    inputs: 'Call session.storyParts() on the current package and resolved sections.',
    lifetime: 'Each call collects the parts without opening editable story stores.',
    work: 'Story part enumerations',
    actionCounters: ['storyParts'],
    test: 'editor/__tests__/bookmark-goto.test.ts',
  },
  'binding.search': {
    question: 'Which visible text matches the query?',
    owner: 'binding/document-search.ts#collectTextMatches',
    inputs: 'Stories, paragraph nodes, field mode, query and search options',
    lifetime: 'Per paragraph and field mode for text. Each search walks the requested stories.',
    work: 'Paragraphs consulted, projections built and matches returned',
    test: 'binding/__tests__/document-search.test.ts',
  },
  'editor.order': {
    question:
      'Where is a paragraph in editable story order, including paragraphs absent from layout?',
    owner: 'editor/surface-scope.ts#storyParagraphOrder',
    inputs: 'Session and story scope. Use indexPositions on the returned order for positions.',
    lifetime: 'Recent body roots share order. Other stories enumerate on each call.',
    work: 'Paragraph IDs copied by the session, even when paragraph nodes are cached',
    actionCounters: ['paragraphIds', 'paragraphIdsIn'],
    test: 'editor/__tests__/paginated-surface.test.ts',
  },
  'editor.bookmarks': {
    question: 'Which bookmarks exist, and which contain the selection start?',
    owner: 'editor/surface-bookmarks.ts#createSurfaceBookmarks',
    inputs: 'Story parts, active story, and ordered selection start',
    lifetime: 'Records per part. The list computes selection state on demand.',
    work: 'Summary list requests including selection membership',
    actionCounters: ['lists'],
    test: 'editor/__tests__/bookmark-commands.test.ts',
  },
  'editor.toc': {
    question: 'Which covered tables of contents can the first deletion step remove?',
    owner: 'editor/range-toc-removal.ts#coveredTocRemoval',
    inputs: 'Part, covered paragraphs, selectable order and field mode',
    lifetime: 'Intermediate parts per input part and table of contents',
    work: 'Removal plans and removal IDs returned',
    counters: ['toc.plans', 'toc.removed'],
    test: 'editor/__tests__/toc-write-lock-cost.test.ts',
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
  'editor.openingArrow': {
    question: 'How far must the editor lay out the document before Left or Right can move?',
    owner: 'editor/surface-progressive-open.ts#nextPrefixLimit',
    inputs: 'Published body limit, layout blocks, and the caret paragraph ID',
    lifetime: 'One arrow key while the document opens',
    work: 'Read through the caret block once, then include its successor in layout',
    test: 'editor/__tests__/opening-motion-limit.test.ts',
  },
  'editor.image': {
    question: 'Would the store refuse image insertion at the target?',
    owner: 'editor/docx-editor-images.ts#insertImageDryRunRefusal',
    inputs: 'Surface, selection or explicit target, and image command',
    lifetime: 'One dry run. Use gateImageCommand for full eligibility.',
    work: 'Speculative edit operations and affected paragraphs',
    test: 'editor/__tests__/insert-image-range-selection.test.ts',
  },
} as const satisfies Record<string, Read>;
