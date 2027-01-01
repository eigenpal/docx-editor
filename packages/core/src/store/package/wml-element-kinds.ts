// The typed kind of each WordprocessingML element name, by its parent (ECMA-376 Part 1 §17).

import { staysGenericUnder } from './ooxml-structure-repair.ts';
import type { KnownKind } from './ooxml-shared.ts';

const KNOWN_WML_ELEMENTS: Readonly<Record<string, KnownKind>> = {
  document: 'document',
  body: 'body',
  p: 'paragraph',
  r: 'run',
  rPr: 'runProperties',
  t: 'text',
  delText: 'deletedText',
  pPr: 'paragraphProperties',
  tab: 'tab',
  br: 'hardBreak',
  cr: 'hardBreak',
  fldChar: 'fldChar',
  instrText: 'instrText',
  fldSimple: 'fldSimple',
  footnotes: 'footnotes',
  endnotes: 'endnotes',
  footnote: 'note',
  endnote: 'note',
  footnoteReference: 'noteReference',
  endnoteReference: 'noteReference',
  footnoteRef: 'noteRef',
  endnoteRef: 'noteRef',
  separator: 'separator',
  continuationSeparator: 'continuationSeparator',
  tbl: 'table',
  tr: 'tableRow',
  tc: 'tableCell',
  tblGrid: 'tableGrid',
  tblPr: 'tableProperties',
  hyperlink: 'hyperlink',
  bookmarkStart: 'bookmarkStart',
  bookmarkEnd: 'bookmarkEnd',
  moveFromRangeStart: 'moveFromRangeStart',
  moveFromRangeEnd: 'moveFromRangeEnd',
  moveToRangeStart: 'moveToRangeStart',
  moveToRangeEnd: 'moveToRangeEnd',
  commentRangeStart: 'commentRangeStart',
  commentRangeEnd: 'commentRangeEnd',
  commentReference: 'commentReference',
  comments: 'comments',
  comment: 'comment',
  sdt: 'contentControl',
};

/**
 * The three `w:sdt` members that are only themselves INSIDE a `w:sdt`.
 *
 * Typed by parent for the same reason the revision wrappers are: a stray `w:sdtContent`
 * elsewhere in a document is not a control's content, and typing it there would demote
 * whatever container held it — a body with one misplaced element would stop reporting
 * its own paragraphs.
 */
const CONTENT_CONTROL_INVALID_PARENTS: ReadonlySet<string> = new Set([
  'r',
  'rPr',
  'pPr',
  'trPr',
  'tcPr',
  'tblPr',
  'tblPrEx',
  'numPr',
  'sectPr',
  'sdtPr',
  'sdtEndPr',
]);

const SDT_MEMBER_KINDS: Readonly<Record<string, KnownKind>> = {
  sdtPr: 'contentControlProperties',
  sdtEndPr: 'contentControlEndProperties',
  sdtContent: 'contentControlContent',
};

/**
 * `w:ins` / `w:del` / `w:moveFrom` / `w:moveTo` in a CONTENT position, by parent.
 *
 * These four names are overloaded in WML. In a content position they wrap runs and are
 * a revision to the text. In a property position they are a revision to something else
 * entirely and hold no content:
 *
 * | Position | Meaning |
 * | --- | --- |
 * | `w:pPr/w:rPr/w:ins` | the PARAGRAPH MARK was inserted (`EG_ParaRPrTrackChanges`) |
 * | `w:trPr/w:del` | the table ROW was deleted |
 * | `w:tcPr/w:cellIns` | the CELL was inserted |
 * | `w:numPr/w:ins` | the numbering reference was inserted |
 *
 * Typing the property-position ones as content revisions would put empty wrappers into
 * the flow and invite a walker to "accept" them by deletion, which for a row leaves the
 * row present while reporting the deletion applied. They stay generic and are read by
 * name where their own semantics are implemented.
 *
 * Classification is by parent rather than by children because an EMPTY `w:ins` is legal
 * in both positions, so the children cannot tell them apart.
 */
const REVISION_CONTENT_KINDS: Readonly<Record<string, KnownKind>> = {
  ins: 'revisionInsert',
  del: 'revisionDelete',
  moveFrom: 'revisionMoveFrom',
  moveTo: 'revisionMoveTo',
};

/** Parents whose `w:ins`/`w:del` children are property revisions, not content revisions. */
const PROPERTY_REVISION_PARENTS: ReadonlySet<string> = new Set([
  'rPr',
  'pPr',
  'trPr',
  'tcPr',
  'tblPr',
  'tblPrEx',
  'numPr',
  'sectPr',
  'rPrChange',
  'pPrChange',
  'trPrChange',
  'tcPrChange',
  'tblPrChange',
  'tblPrExChange',
  'sectPrChange',
]);

/**
 * @internal The kind for a WML element given the local name of its parent element.
 *
 * `parentLocalName` is undefined at a part root, where no revision element is in a
 * property position anyway.
 */
export function wmlKindFor(
  localName: string,
  parentLocalName: string | undefined
): KnownKind | 'generic' {
  const revision = REVISION_CONTENT_KINDS[localName];
  if (revision !== undefined) {
    return parentLocalName !== undefined && PROPERTY_REVISION_PARENTS.has(parentLocalName)
      ? 'generic'
      : revision;
  }
  const sdtMember = SDT_MEMBER_KINDS[localName];
  if (sdtMember !== undefined) return parentLocalName === 'sdt' ? sdtMember : 'generic';
  // A `w:sdt` reaches every CONTENT position WML has, but never a run's or a property
  // container's inside. Typed there it would demote the run that holds it, and a demoted
  // run takes its own text out of the addressable flow — the control stays generic.
  if (localName === 'sdt') {
    return parentLocalName !== undefined && CONTENT_CONTROL_INVALID_PARENTS.has(parentLocalName)
      ? 'generic'
      : 'contentControl';
  }
  // `w:br`/`w:cr` are run content (`EG_RunInnerContent`). A stray one written straight under a
  // paragraph or link, typed, demoted that container — and layout drops a generic paragraph
  // whole. It stays generic at its position instead, so the runs around it keep painting.
  if ((localName === 'br' || localName === 'cr') && parentLocalName !== undefined) {
    return parentLocalName === 'r' ? 'hardBreak' : 'generic';
  }
  if (parentLocalName !== undefined && staysGenericUnder(localName, parentLocalName))
    return 'generic';
  return KNOWN_WML_ELEMENTS[localName] ?? 'generic';
}
