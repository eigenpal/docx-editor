// Development only. Call the typed owner directly. Never import this directory from packages/.
interface Read {
  question: string;
  owner: `${'store' | 'binding' | 'layout' | 'editor'}/${string}.ts#${string}`;
  /** A change to any input requires a new answer unless the owner proves equality. */
  inputs: string;
  lifetime: string;
  work: string;
  /** Paths in one trial row. Omit for inventory-only entries. */
  counters?: readonly string[];
  test: `${string}/__tests__/${string}.test.ts`;
}

// Paths start at packages/core/src. This inventory describes the existing engine.
// Work names identify what to measure. Only the scenarios in read-bench run here.
export const reads = {
  'store.node': {
    question: 'Where is a node in one part?',
    owner: 'store/package/ooxml-edit.ts#findNode',
    inputs: 'Part root and node ID',
    lifetime: 'The current root owns the index. An edit can move it to the next root.',
    work: 'Complete index builds and node visits',
    counters: ['toc.indexBuilds', 'toc.indexVisits'],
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
  'binding.search': {
    question: 'Which visible text matches the query?',
    owner: 'binding/document-search.ts#collectTextMatches',
    inputs: 'Stories, paragraph nodes, field mode, query and search options',
    lifetime: 'Per paragraph and field mode for text. Each search walks the requested stories.',
    work: 'Paragraphs consulted, projections built and matches returned',
    test: 'binding/__tests__/document-search.test.ts',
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
