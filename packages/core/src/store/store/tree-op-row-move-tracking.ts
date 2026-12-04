// How a table row move proposed in suggesting mode records itself, from what the rows hold.
//
// Other DOCX applications pick one of three forms (`tree-op-tracked-row-move.ts`):
//
//   - The moved form (`w:moveFrom` / `w:moveTo`, 17.13.5.21 to 17.13.5.28) for most rows. Another
//     author's insertion (`w:ins`, `CT_RunTrackChange`, 17.13.5.18; a paragraph mark insertion,
//     `CT_TrackChange`, 17.13.5.16; a row insertion, `w:trPr/w:ins`, 17.13.5.17) stays in the
//     source copy. A deletion (`w:del`, 17.13.5.14) of any author is dropped: its text is plain
//     moved text in both copies. A run formatting change (`w:rPrChange`, 17.13.5.31) stays in both.
//   - The replaced form, a row insertion at the destination and a row deletion at the source
//     (`w:trPr/w:ins` and `w:trPr/w:del`, 17.13.5.17 and 17.13.5.12), when the rows hold the
//     moving author's own pending insertion.
//   - The locked form, an untracked destination and a deleted source inside the named move
//     ranges, when a block content control in the rows locks its content (`w:lock`,
//     `ST_Lock` `contentLocked` or `sdtContentLocked`, 17.5.2.23). The control content is
//     moved, never edited.

import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlTableRowNode } from '../package/ooxml-tree.ts';
import { wmlAttributeValue, wmlChildNamed } from './tree-op-table-shared.ts';
import { invalidRevisionAttribution, type RevisionAttributionInput } from './tree-op-types.ts';
import type { TreeOpRejection } from './tree-op-types.ts';

/**
 * How a row move tracks: not at all, in the moved form with a copy left at the source, in the
 * replaced form, in the locked form, as the author's own proposed rows, or as the destination
 * rows of the author's own pending move.
 */
export type RowMoveTracking = 'none' | 'copy' | 'replace' | 'locked' | 'own' | 'arrived';

/**
 * Content a copy cannot duplicate: each carries an identity that must stay unique in the
 * package (a bookmark or comment id, a note reference, a drawing's `wp:docPr` id, a field's
 * state, a control's `w:id`), or a revision the copy would restate under another author.
 */
const NOT_COPYABLE = new Set([
  'bookmarkStart',
  'bookmarkEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'commentReference',
  'footnoteReference',
  'endnoteReference',
  'drawing',
  'pict',
  'object',
  'fldChar',
  'fldSimple',
  'instrText',
  'delInstrText',
  'sdt',
  'customXml',
  'permStart',
  'permEnd',
  'tbl',
  'ins',
  'del',
  'moveFrom',
  'moveTo',
  'moveFromRangeStart',
  'moveFromRangeEnd',
  'moveToRangeStart',
  'moveToRangeEnd',
  'customXmlInsRangeStart',
  'customXmlInsRangeEnd',
  'customXmlDelRangeStart',
  'customXmlDelRangeEnd',
  'customXmlMoveFromRangeStart',
  'customXmlMoveFromRangeEnd',
  'customXmlMoveToRangeStart',
  'customXmlMoveToRangeEnd',
  'cellIns',
  'cellDel',
  'cellMerge',
  'rPrChange',
  'pPrChange',
  'trPrChange',
  'tcPrChange',
  'tblPrExChange',
  'numberingChange',
]);

/** Inline containers whose runs the moved form wraps in place (`tree-op-tracked-row-move.ts`). */
export const INLINE_PARENTS: ReadonlySet<string> = new Set([
  'p',
  'hyperlink',
  'smartTag',
  'dir',
  'bdo',
]);

/** What a walk of the rows found that decides the form. */
interface Found {
  /** The moving author's own insertion of run content or of a paragraph mark. */
  own: boolean;
  /** A block content control whose lock forbids editing its content. */
  locked: boolean;
  /** Another author's insertion of run content. */
  insert: boolean;
  /** Another kept or dropped revision: a paragraph mark insertion, a deletion, a format change. */
  other: boolean;
  /** A block content control of any lock. */
  control: boolean;
}

/** Where the walk of a row stands. */
interface WalkAt {
  readonly node: OoxmlNode;
  readonly parent: string;
  readonly grandparent: string;
  /** Inside a cell: a `w:sdt` here, outside a paragraph, is a block control. */
  readonly cell: boolean;
  /** Inside a paragraph: a `w:sdt` here is an inline control. */
  readonly inline: boolean;
  /** Inside control properties, whose extensions (`w14:checkbox`, `w15:*`) carry no ids. */
  readonly properties: boolean;
  /** Inside a block control whose lock forbids editing its content. */
  readonly locked: boolean;
}

const lockOf = (control: OoxmlElement): string | undefined => {
  const properties = wmlChildNamed(control, 'sdtPr');
  const lock = properties && wmlChildNamed(properties, 'lock');
  return lock && wmlAttributeValue(lock, 'val');
};

/**
 * A revision the moved or replaced form handles, recorded in `found`; `false` for any other.
 * `w:trPr/w:ins` is read by `rowInsertionAuthor`.
 */
function handledRevision(at: WalkAt, node: OoxmlElement, author: string, found: Found): boolean {
  const own = (wmlAttributeValue(node, 'author') ?? author) === author;
  const run = INLINE_PARENTS.has(at.parent);
  const mark = at.parent === 'rPr' && at.grandparent === 'pPr';
  if (node.localName === 'ins' && (run || mark)) {
    if (own) found.own = true;
    else if (run) found.insert = true;
    else found.other = true;
    return true;
  }
  if (node.localName === 'ins' && at.parent === 'trPr') return !own;
  if (node.localName === 'del' && run) {
    found.other = true;
    return true;
  }
  if (node.localName === 'rPrChange' && !own && at.parent === 'rPr' && at.grandparent === 'r') {
    found.other = true;
    return true;
  }
  return false;
}

/**
 * The content of `row` that decides its form, or `null` when no form can copy it. Bounded walk:
 * an exhausted budget reads as `null`, fail-closed. A block content control in a cell (`w:sdt`,
 * `CT_SdtBlock`, 17.5.2.29) is copyable: the copy takes control ids of its own.
 */
function walk(row: OoxmlNode, author: string): Found | null {
  const found: Found = { own: false, locked: false, insert: false, other: false, control: false };
  const stack: WalkAt[] = [
    {
      node: row,
      parent: '',
      grandparent: '',
      cell: false,
      inline: false,
      properties: false,
      locked: false,
    },
  ];
  let budget = 20_000;
  while (stack.length > 0) {
    if ((budget -= 1) < 0) return null;
    const at = stack.pop()!;
    const { node } = at;
    if (node.kind === 'textValue') continue;
    if (node.namespaceUri !== WML_NAMESPACE_URI && node !== row) {
      // Foreign markup (`mc:AlternateContent`, `w14:*` extensions) may carry its own ids.
      const benign =
        at.properties || node.localName === 'ligatures' || node.localName === 'numForm';
      if (!benign) return null;
    }
    let locked = at.locked;
    const blockControl = node.kind === 'contentControl' && at.cell && !at.inline;
    if (blockControl) {
      found.control = true;
      const lock = lockOf(node);
      if (lock === 'contentLocked' || lock === 'sdtContentLocked') locked = true;
      if (locked) found.locked = true;
    } else if (NOT_COPYABLE.has(node.localName) && !handledRevision(at, node, author, found)) {
      return null;
    }
    for (const child of node.children)
      stack.push({
        node: child,
        parent: node.localName,
        grandparent: at.parent,
        cell: at.cell || node.kind === 'tableCell',
        inline: at.inline || node.kind === 'paragraph',
        properties: at.properties || node.kind === 'contentControlProperties',
        locked,
      });
  }
  return found;
}

/** The author of a row's `w:trPr/w:ins`, `null` with none, `false` for a row deletion. */
function rowInsertionAuthor(row: OoxmlTableRowNode): string | null | false {
  const trPr = wmlChildNamed(row, 'trPr');
  if (trPr && wmlChildNamed(trPr, 'del')) return false;
  const ins = trPr && wmlChildNamed(trPr, 'ins');
  return ins ? (wmlAttributeValue(ins, 'author') ?? false) : null;
}

export function trackingOf(
  rows: readonly OoxmlTableRowNode[],
  revision: RevisionAttributionInput | undefined
): RowMoveTracking | TreeOpRejection {
  if (revision === undefined) return 'none';
  if (invalidRevisionAttribution(revision)) return 'invalid-property-value';
  const authors = rows.map(rowInsertionAuthor);
  // Rows the author proposed already: the proposal just moves, and rejecting it still
  // removes them, wherever they are.
  if (authors.every((author) => author === revision.author)) return 'own';
  // A row deletion, and the author's own row insertion among other rows, are not moved.
  if (authors.some((author) => author === false || author === revision.author))
    return 'unsupported-revision';
  const inserted = authors.some((author) => author !== null);
  const found: Found = { own: false, locked: false, insert: false, other: false, control: false };
  for (const row of rows) {
    const one = walk(row, revision.author);
    if (!one) return 'unsupported-revision';
    found.own ||= one.own;
    found.locked ||= one.locked;
    found.insert ||= one.insert;
    found.other ||= one.other;
    found.control ||= one.control;
  }
  // The locked form restates the rows whole, with no pending change in them.
  if (found.locked)
    return found.own || found.insert || found.other || inserted ? 'unsupported-revision' : 'locked';
  // The replaced form keeps another author's run insertion inside its deletion, nothing else.
  if (found.own)
    return found.control || found.other || inserted ? 'unsupported-revision' : 'replace';
  return 'copy';
}
