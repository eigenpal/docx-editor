// One walk of a paragraph or table row for the save passes that each read the whole tree.
//
// Most blocks have no revisions, text boxes, nested tables or shapes to repair. One walk
// answers these questions. A later save reuses it for each unchanged immutable block.
//
// A cell can hold most of a document, as a nested table or as thousands of paragraphs (CT_Row,
// CT_Tc and CT_Tbl, ECMA-376 Part 1, 17.4.78, 17.4.65 and 17.4.37). An edit in it makes a new
// outer row. The walk of that row can add up the summaries of nested blocks that the edit left in
// place; see `REUSE_AFTER_NODES`. Other save passes, such as the serializer, still read them.

import { isMcAlternateContent } from './drawing-projection-walk.ts';
import { MC_NAMESPACE_URI, WML_NAMESPACE_URI } from './ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { REVISION_ID_BEARING } from '../store/tree-op-revision-ids.ts';

/** The range families whose start and end share one revision id. */
export const PAIRED_RANGE_FAMILIES = [
  'moveFrom',
  'moveTo',
  'customXmlIns',
  'customXmlDel',
  'customXmlMoveFrom',
  'customXmlMoveTo',
] as const;

/** WML elements whose `w:id` is a revision id. */
const REVISION_ID_ELEMENTS: ReadonlySet<string> = new Set([
  ...REVISION_ID_BEARING,
  ...PAIRED_RANGE_FAMILIES.flatMap((family) => [`${family}RangeStart`, `${family}RangeEnd`]),
]);

/**
 * The nodes one walk reads before nested paragraphs get summaries of their own. A paragraph in
 * an ordinary cell keeps no state: a walk reads that cell again. A walk that has met a nested
 * table, a shape or an `mc:AlternateContent` uses the summaries of nested blocks at once.
 *
 * Each row around an edit has a count of its own. The count does not limit content outside
 * nested blocks, or an `mc:Fallback`, which a walk reads in full.
 */
const REUSE_AFTER_NODES = 1024;

/** What one walk of a block found. */
export interface BlockScanSummary {
  /** Nodes in the block, the block itself and text values included. */
  readonly size: number;
  /** Element count for the shape scan's budget. Null if the table or shape
   * pass must inspect this block, including all alternate representations. */
  readonly plainElements: number | null;
  /** Whether the block holds an `mc:AlternateContent`. */
  readonly alternateContent: boolean;
  /** Whether the block holds an element that can carry a revision id. */
  readonly revisionIds: boolean;
  /** A w:numPr (CT_NumPr, ECMA-376 Part 1 §17.3.1.19) outside a fallback. */
  readonly numbering?: true;
  /** `w:txbxContent` stories in the block, outside any `mc:Fallback`. */
  readonly textBoxes: number;
  /**
   * The revision id elements of the block in document order, when the block holds no text box
   * story and no `mc:Fallback`: then they are all of one story and all read. Otherwise null,
   * and the revision id pass walks the block itself. A nested block stands in the list as its
   * own summary, so no list is copied into the next one out. Read with {@link visitRevisions}.
   */
  readonly revisionElements: readonly (OoxmlElement | BlockScanSummary)[] | null;
  /** The `w:id` value of each element in `revisionElements`, in the same order. */
  readonly revisionValues: readonly (string | undefined)[] | null;
  /** Whether every one of `revisionElements` is a single revision element, not a range. */
  readonly singleOnly: boolean;
}

/** The value of an element's `w:id`, or undefined when it has none. */
function wmlIdOf(element: OoxmlElement): string | undefined {
  const attributes = element.attributes;
  for (let index = 0; index < attributes.length; index += 1) {
    const attribute = attributes[index]!;
    if (attribute.localName === 'id' && attribute.namespaceUri === WML_NAMESPACE_URI) {
      return attribute.value;
    }
  }
  return undefined;
}

/**
 * By block identity: an edit gives every block around it a new object and keeps its id. What a
 * summary holds is below its block, so it keeps no earlier revision of the document alive.
 */
const summaries = new WeakMap<OoxmlElement, BlockScanSummary>();

/** The lists of every block without a revision, which is almost every block. */
const NO_REVISIONS: readonly never[] = Object.freeze([]);

/** Blocks with fewer nodes than this can share a summary, so at most 64 x 64 summaries are shared. */
const SHARED_SUMMARY_NODES = 64;

/**
 * One frozen summary for all small blocks of one size that hold no revision, text box, nested
 * table or shape. It has numbers and flags only, never a node, so documents can share it.
 */
const sharedSummaries = new Map<number, BlockScanSummary>();

function plainSummary(size: number, plainElements: number): BlockScanSummary {
  const key = size * SHARED_SUMMARY_NODES + plainElements;
  const known = sharedSummaries.get(key);
  if (known !== undefined) return known;
  const summary: BlockScanSummary = Object.freeze({
    size,
    plainElements,
    alternateContent: false,
    revisionIds: false,
    textBoxes: 0,
    revisionElements: NO_REVISIONS,
    revisionValues: NO_REVISIONS,
    singleOnly: true,
  });
  sharedSummaries.set(key, summary);
  return summary;
}

/** Reads the revision id elements of a summary, and of the summaries in it, in order. */
export function visitRevisions(
  summary: BlockScanSummary,
  visit: (element: OoxmlElement, value: string | undefined) => void
): void {
  const { revisionElements, revisionValues } = summary;
  if (!revisionElements || !revisionValues) return;
  for (let index = 0; index < revisionElements.length; index += 1) {
    const entry = revisionElements[index]!;
    if ('kind' in entry) visit(entry, revisionValues[index]);
    else visitRevisions(entry, visit);
  }
}

/** What a block walk counts inside one `mc:Fallback`: no text box there is a story. */
function fallbackScan(fallback: OoxmlElement): {
  size: number;
  revisionIds: boolean;
  alternateContent: boolean;
} {
  let size = 0;
  let revisionIds = false;
  let alternateContent = false;
  const nodes: OoxmlNode[] = [fallback];
  while (nodes.length > 0) {
    const node = nodes.pop()!;
    size += 1;
    if (node.kind === 'textValue') continue;
    if (node.namespaceUri === WML_NAMESPACE_URI && REVISION_ID_ELEMENTS.has(node.localName)) {
      revisionIds = true;
    }
    if (isMcAlternateContent(node)) alternateContent = true;
    for (const child of node.children) nodes.push(child);
  }
  return { size, revisionIds, alternateContent };
}

/** The summary of a paragraph or table row, from one walk per block identity. */
export function blockScanSummary(block: OoxmlElement): BlockScanSummary {
  const known = summaries.get(block);
  if (known !== undefined) return known;
  let walked = 0;
  let size = 0;
  let plainElements: number | null = 0;
  let alternateContent = false;
  let revisionIds = false;
  let textBoxes = 0;
  let numbering = false;
  let nested = false;
  let singleOnly = true;
  let elements: (OoxmlElement | BlockScanSummary)[] | undefined;
  let values: (string | undefined)[] | undefined;
  // Children go on the stack last first, so nodes leave it in document order.
  const nodes: OoxmlNode[] = [block];
  while (nodes.length > 0) {
    const node = nodes.pop()!;
    // Once this block needs a full scan, the table pass asks for each block in it by itself.
    // A block inside `mc:Fallback` never gets here: its text boxes are no stories.
    if (
      walked > 0 &&
      (plainElements === null || walked >= REUSE_AFTER_NODES) &&
      (node.kind === 'paragraph' || node.kind === 'tableRow')
    ) {
      const inner = blockScanSummary(node);
      size += inner.size;
      if (plainElements !== null) {
        plainElements = inner.plainElements === null ? null : plainElements + inner.plainElements;
      }
      if (inner.alternateContent) alternateContent = true;
      textBoxes += inner.textBoxes;
      if (inner.numbering) numbering = true;
      if (!inner.revisionElements) nested = true;
      if (!inner.singleOnly) singleOnly = false;
      if (inner.revisionIds) {
        revisionIds = true;
        (elements ??= []).push(inner);
        (values ??= []).push(undefined);
      }
      continue;
    }
    walked += 1;
    size += 1;
    if (node.kind === 'textValue') continue;
    // Include generic w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37), spPr
    // (CT_ShapeProperties, §20.1.2.2.35) and a:ln (CT_LineProperties,
    // §20.1.2.2.24). A matching local name only requests a full scan.
    if (plainElements !== null) {
      if (node.localName === 'tbl' || node.localName === 'spPr' || node.localName === 'ln')
        plainElements = null;
      else plainElements++;
    }
    if (node.namespaceUri === WML_NAMESPACE_URI) {
      if (node.localName === 'numPr') numbering = true;
      if (REVISION_ID_ELEMENTS.has(node.localName)) {
        revisionIds = true;
        (elements ??= []).push(node);
        (values ??= []).push(wmlIdOf(node));
        if (singleOnly && !REVISION_ID_BEARING.has(node.localName)) singleOnly = false;
      } else if (node.localName === 'txbxContent') {
        nested = true;
        textBoxes += 1;
      }
    } else if (node.namespaceUri === MC_NAMESPACE_URI) {
      if (node.localName === 'Fallback') {
        plainElements = null;
        // A fallback's copies are not stories of their own; see `RevisionIdScan.visit`. It is
        // rare, so it takes a walk of its own, and the main walk tracks no fallback state.
        nested = true;
        const inside = fallbackScan(node);
        walked += inside.size - 1;
        size += inside.size - 1;
        if (inside.revisionIds) revisionIds = true;
        if (inside.alternateContent) alternateContent = true;
        continue;
      }
      if (!alternateContent && isMcAlternateContent(node)) {
        alternateContent = true;
        plainElements = null;
      }
    }
    const children = node.children;
    for (let index = children.length - 1; index >= 0; index -= 1) nodes.push(children[index]!);
  }
  // A block that `plainElements` counts has no `mc:AlternateContent`, and no shape to repair.
  const shared =
    plainElements !== null && !revisionIds && !numbering && !nested && size < SHARED_SUMMARY_NODES;
  const summary = shared
    ? plainSummary(size, plainElements!)
    : {
        size,
        plainElements,
        alternateContent,
        revisionIds,
        textBoxes,
        ...(numbering ? { numbering: true as const } : {}),
        revisionElements: nested ? null : (elements ?? NO_REVISIONS),
        revisionValues: nested ? null : (values ?? NO_REVISIONS),
        singleOnly,
      };
  summaries.set(block, summary);
  return summary;
}
