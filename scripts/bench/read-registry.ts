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
  /** Visits to the published page and order arrays during one editor action. */
  pageCounters?: readonly string[];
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
  'store.paragraphs': {
    question: 'Which paragraph nodes belong to this story root?',
    owner: 'store/package/story-blocks.ts#storyParagraphs',
    inputs: 'The immutable story root',
    lifetime: 'Each call walks the story. Find retains recent lists by root.',
    work: 'Story walks and paragraphs returned, separate from visits to the cached list',
    actionCounters: ['storyWalks', 'walkedParagraphs'],
    test: 'binding/__tests__/document-search.test.ts',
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
    pageCounters: ['displayIds'],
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
  'layout.range': {
    question: 'Which pages can contain part of this selection?',
    owner: 'layout/selection-rects.ts#pagesHoldingRange',
    inputs: 'Layout, ordered selection endpoints and paragraph order index',
    lifetime: 'Each range read filters pages by their order spans.',
    work: 'Page visits while extending a selection on the last page',
    pageCounters: ['otherPageVisits'],
    test: 'layout/__tests__/selection-rects-page-filter.test.ts',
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
  'layout.breaks': {
    question: 'Where should navigation land after leading breaks?',
    owner: 'layout/paragraph-start-page.ts#pastLeadingBreaks',
    inputs: 'Ordered body page list and position',
    lifetime: 'Two lazy maps per immutable page list',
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
    test: 'layout/__tests__/paragraph-start-page.test.ts',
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
    owner: 'binding/document-search.ts#collectTextMatchesForQueries',
    inputs: 'Stories, paragraph nodes, field mode, query and search options',
    lifetime: 'Per paragraph and field mode for text. Each search walks the requested stories.',
    work: 'Session requests, result builds and paragraph visits, including text box discovery',
    actionCounters: ['searchCalls', 'searchBuilds', 'searchVisits'],
    test: 'binding/__tests__/document-search.test.ts',
  },
  'editor.order': {
    question:
      'Where is a paragraph in editable story order, including paragraphs absent from layout?',
    owner: 'editor/surface-scope.ts#storyParagraphOrder',
    inputs: 'Session and story scope. Use indexPositions on the returned order for positions.',
    lifetime: 'Recent body roots share order. Other stories enumerate on each call.',
    work: 'Paragraph IDs copied by the session, even when paragraph nodes are cached',
    actionCounters: ['paragraphIds', 'paragraphIdsIn', 'orderBuilds'],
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
  'editor.image': {
    question: 'Would the store refuse image insertion at the target?',
    owner: 'editor/docx-editor-images.ts#insertImageDryRunRefusal',
    inputs: 'Surface, selection or explicit target, and image command',
    lifetime: 'One dry run. Use gateImageCommand for full eligibility.',
    work: 'Speculative edit operations and affected paragraphs',
    test: 'editor/__tests__/insert-image-range-selection.test.ts',
  },
} as const satisfies Record<string, Read>;
