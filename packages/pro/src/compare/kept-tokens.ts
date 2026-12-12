/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Reads a story part as a flat sequence of comparable tokens, for the compare option that keeps
 * the original's tracked changes.
 *
 * A token is one UTF-16 code unit of text, one inline object (tab, break, drawing, field
 * character, note reference, math), or one paragraph mark. Each token records where it sits:
 * its paragraph, its run and run child, and the inline wrappers around it (`w:hyperlink`,
 * `w:sdt`, and the content revisions `w:ins` and `w:del`, ECMA-376 Part 1 17.13.5.18 and
 * 17.13.5.14, both CT_RunTrackChange).
 *
 * Both documents are read the same way. The original's insertions stay visible and its
 * deletions are hidden, which gives the original's accepted text. The compare result's
 * deletions stay visible and its insertions are hidden, which gives its rejected text. Both
 * views are the accepted original, so their tokens pair one to one.
 */
import { attributeOf, childNamed, elementChildren, type ElementNode } from './xml-fragments.ts';

export const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** Which view of a document its tokens are read in. */
export type TokenView = 'accepted' | 'rejected';

/** One piece of a run: a code unit of a text element, or one other run child. */
export interface Piece {
  readonly child: ElementNode;
  /** The code unit's offset in the text element, or -1 for any other run child. */
  readonly offset: number;
  token?: Token;
}

/** A run or another inline element of a paragraph, with the wrappers around it. */
export interface Leaf {
  readonly node: ElementNode;
  /** Inline wrappers between the paragraph and the leaf, outermost first. */
  readonly chain: readonly ElementNode[];
  /** For a run: its pieces in order. Empty for any other leaf. */
  readonly pieces: Piece[];
  /** For an inline element that is content (math, an unknown object): its token. */
  token?: Token;
  readonly paragraph: ParagraphInfo;
  /** Whether the view hides the leaf: a deletion in the original, an insertion in the result. */
  readonly hidden: boolean;
}

export interface ParagraphInfo {
  readonly node: ElementNode;
  /** The element that holds the paragraph: a body, cell, content control, or note. */
  readonly parent: ElementNode;
  /** The block elements from the part's root to `parent`, outermost first. */
  readonly ancestors: readonly ElementNode[];
  readonly row: ElementNode | undefined;
  readonly leaves: Leaf[];
  readonly pPr: ElementNode | undefined;
  /** The paragraph mark's run properties, `w:pPr/w:rPr` (CT_ParaRPr, 17.3.1.29). */
  readonly markRPr: ElementNode | undefined;
  mark?: Token;
}

export interface Token {
  readonly key: string;
  readonly paragraph: ParagraphInfo;
  readonly leaf?: Leaf;
  readonly piece?: Piece;
  /** Set for the paragraph mark token. */
  readonly isMark: boolean;
  /** Whether the view hides the token. */
  readonly hidden: boolean;
}

/** An original-document event in document order: a token, or content the original deletes. */
export type OriginalEvent =
  | { readonly type: 'token'; readonly token: Token }
  | { readonly type: 'leaf'; readonly leaf: Leaf }
  | { readonly type: 'mark'; readonly paragraph: ParagraphInfo }
  | { readonly type: 'row'; readonly row: ElementNode; readonly table: ElementNode }
  /** A table whose rows the original all deletes, with the block elements that hold it. */
  | {
      readonly type: 'table';
      readonly table: ElementNode;
      readonly ancestors: readonly ElementNode[];
    };

export interface TokenizedPart {
  readonly tokens: Token[];
  readonly paragraphs: ParagraphInfo[];
  readonly events: OriginalEvent[];
  /** Range markers and comment references, as `localName:id`. */
  readonly markers: Set<string>;
  /** Range boundaries inside original deletions must return with their deleted runs. */
  readonly deletedBoundaries: Set<string>;
  /** Each row of the part with the table that holds it. */
  readonly rowTables: Map<ElementNode, ElementNode>;
}

const isW = (node: ElementNode, name: string) =>
  node.namespaceUri === W_NS && node.localName === name;

const INSERTIONS = new Set(['ins', 'moveTo']);
const DELETIONS = new Set(['del', 'moveFrom']);
export const CONTENT_REVISIONS = new Set(['ins', 'del', 'moveFrom', 'moveTo']);

/** Inline wrappers whose content is part of the paragraph's inline sequence. */
const WRAPPERS = new Set(['hyperlink', 'smartTag', 'customXml', 'fldSimple', 'dir', 'bdo']);
/** A wrapper's own properties child, which belongs to its shell, never to its content. */
export const WRAPPER_PROPERTIES = new Set(['smartTagPr', 'customXmlPr', 'fldData']);

/** Zero-width inline markers: they hold a position, not content. */
const MARKERS = new Set([
  'bookmarkStart',
  'bookmarkEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'permStart',
  'permEnd',
  'proofErr',
  'moveFromRangeStart',
  'moveFromRangeEnd',
  'moveToRangeStart',
  'moveToRangeEnd',
  'customXmlInsRangeStart',
  'customXmlInsRangeEnd',
  'customXmlDelRangeStart',
  'customXmlDelRangeEnd',
]);

/** Run children that hold no content of their own: layout caches and comment anchors. */
const ZERO_WIDTH_RUN_CHILDREN = new Set(['rPr', 'lastRenderedPageBreak', 'commentReference']);

/** Elements whose content is never block content of the part. */
const SKIPPED_BLOCKS = new Set([
  'sectPr',
  'tblPr',
  'tblGrid',
  'trPr',
  'tcPr',
  'tblPrEx',
  'sdtPr',
  'sdtEndPr',
]);

const textOf = (node: ElementNode) =>
  node.children.map((child) => (child.kind === 'textValue' ? child.value : '')).join('');

/** The key of a run child that is one object token: deleted field codes pair with kept ones. */
const objectKey = (node: ElementNode) =>
  `\u0001${node.localName === 'delInstrText' ? 'instrText' : node.localName}`;

/** Whether a row's properties (`w:trPr`, CT_TrPr, 17.4.81) hold a revision named in `names`. */
export function rowRevision(row: ElementNode, names: ReadonlySet<string>): ElementNode | undefined {
  const trPr = childNamed(row, 'trPr');
  return (
    trPr &&
    elementChildren(trPr).find((child) => child.namespaceUri === W_NS && names.has(child.localName))
  );
}

/** Whether a paragraph mark's properties hold a revision named in `names`. */
export const markRevision = (markRPr: ElementNode | undefined, names: ReadonlySet<string>) =>
  markRPr &&
  elementChildren(markRPr).find(
    (child) => child.namespaceUri === W_NS && names.has(child.localName)
  );

/**
 * The tokens of a story part in `view`. For the original (`accepted`), `events` also lists
 * what the original deletes, in document order.
 */
export function tokenizePart(root: ElementNode, view: TokenView): TokenizedPart {
  const out: TokenizedPart = {
    tokens: [],
    paragraphs: [],
    events: [],
    markers: new Set(),
    deletedBoundaries: new Set(),
    rowTables: new Map(),
  };
  const hides = view === 'accepted' ? DELETIONS : INSERTIONS;
  walkBlocks(root, [root], undefined, undefined, out, view, hides);
  return out;
}

function walkBlocks(
  node: ElementNode,
  path: readonly ElementNode[],
  row: ElementNode | undefined,
  table: ElementNode | undefined,
  out: TokenizedPart,
  view: TokenView,
  hides: ReadonlySet<string>
): void {
  const inner = (child: ElementNode) => [...path, child];
  for (const child of elementChildren(node)) {
    if (child.namespaceUri === W_NS && SKIPPED_BLOCKS.has(child.localName)) continue;
    if (isW(child, 'p')) {
      paragraph(child, path, row, out, view, hides);
      continue;
    }
    if (isW(child, 'tbl')) {
      // A table the original deletes row by row goes whole on accept: one deleted block.
      const rows = elementChildren(child).filter((kid) => isW(kid, 'tr'));
      if (
        view === 'accepted' &&
        rows.length > 0 &&
        rows.every((kid) => rowRevision(kid, DELETIONS) !== undefined)
      ) {
        out.events.push({ type: 'table', table: child, ancestors: path });
        continue;
      }
      walkBlocks(child, inner(child), row, child, out, view, hides);
      continue;
    }
    if (isW(child, 'tr')) {
      if (table) out.rowTables.set(child, table);
      // A row the original deletes goes whole on accept: its content is one deleted item.
      if (view === 'accepted' && rowRevision(child, DELETIONS)) {
        out.events.push({ type: 'row', row: child, table: table ?? node });
        continue;
      }
      walkBlocks(child, inner(child), child, table, out, view, hides);
      continue;
    }
    if (
      child.namespaceUri === W_NS &&
      (child.localName === 'footnote' ||
        child.localName === 'endnote' ||
        child.localName === 'comment')
    ) {
      // Notes and comments stay in order; the boundary keeps two of them from pairing as one.
      const token: Token = {
        key: `\u0002${child.localName}`,
        paragraph: emptyParagraph(child, path),
        isMark: false,
        hidden: false,
      };
      out.tokens.push(token);
      out.events.push({ type: 'token', token });
      walkBlocks(child, inner(child), row, table, out, view, hides);
      continue;
    }
    // Block content controls, custom XML, and other containers hold blocks.
    walkBlocks(child, inner(child), row, table, out, view, hides);
  }
}

function emptyParagraph(node: ElementNode, ancestors: readonly ElementNode[]): ParagraphInfo {
  const parent = ancestors[ancestors.length - 1]!;
  return {
    node,
    parent,
    ancestors,
    row: undefined,
    leaves: [],
    pPr: undefined,
    markRPr: undefined,
  };
}

function paragraph(
  node: ElementNode,
  ancestors: readonly ElementNode[],
  row: ElementNode | undefined,
  out: TokenizedPart,
  view: TokenView,
  hides: ReadonlySet<string>
): void {
  const pPr = childNamed(node, 'pPr');
  const markRPr = pPr && childNamed(pPr, 'rPr');
  const parent = ancestors[ancestors.length - 1]!;
  const info: ParagraphInfo = { node, parent, ancestors, row, leaves: [], pPr, markRPr };
  out.paragraphs.push(info);
  // A row the result inserts holds only inserted content; its marks hide with it.
  const rowHidden =
    view === 'rejected' && row !== undefined && rowRevision(row, INSERTIONS) !== undefined;
  for (const child of elementChildren(node)) {
    if (isW(child, 'pPr')) continue;
    walkInline(child, [], info, out, view, hides, rowHidden);
  }
  const markHidden = rowHidden || markRevision(markRPr, hides) !== undefined;
  const mark: Token = { key: '¶', paragraph: info, isMark: true, hidden: markHidden };
  info.mark = mark;
  out.tokens.push(mark);
  out.events.push(
    markHidden && view === 'accepted'
      ? { type: 'mark', paragraph: info }
      : { type: 'token', token: mark }
  );
}

function walkInline(
  node: ElementNode,
  chain: readonly ElementNode[],
  info: ParagraphInfo,
  out: TokenizedPart,
  view: TokenView,
  hides: ReadonlySet<string>,
  rowHidden: boolean
): void {
  const name = node.localName;
  const w = node.namespaceUri === W_NS;
  if (w && (CONTENT_REVISIONS.has(name) || WRAPPERS.has(name) || name === 'sdt')) {
    const next = [...chain, node];
    const content = name === 'sdt' ? childNamed(node, 'sdtContent') : node;
    for (const child of content ? elementChildren(content) : []) {
      if (child.namespaceUri === W_NS && WRAPPER_PROPERTIES.has(child.localName)) continue;
      walkInline(child, next, info, out, view, hides, rowHidden);
    }
    return;
  }
  const hidden =
    rowHidden ||
    chain.some((wrapper) => wrapper.namespaceUri === W_NS && hides.has(wrapper.localName));
  const leaf: Leaf = { node, chain, pieces: [], paragraph: info, hidden };
  info.leaves.push(leaf);
  if (w && MARKERS.has(name)) {
    const id = attributeOf(node, 'id', W_NS);
    if (id !== undefined) {
      out.markers.add(`${name}:${id}`);
      // Pair visible range boundaries so restoring a deletion cannot move it past
      // w:commentRangeStart/End (CT_MarkupRange, 17.13.4.4 and 17.13.4.3) or
      // w:bookmarkStart (CT_Bookmark, 17.13.6.2) and w:bookmarkEnd (CT_MarkupRange, 17.13.6.1).
      if (name.startsWith('bookmark') || name.startsWith('commentRange')) {
        if (hidden && view === 'accepted') out.deletedBoundaries.add(`${name}:${id}`);
        if (!hidden)
          leaf.token = pushToken(`\u0003${name}:${id}`, info, leaf, undefined, false, out);
      }
    }
    if (hidden && view === 'accepted') out.events.push({ type: 'leaf', leaf });
    return;
  }
  if (w && name === 'r') {
    for (const child of elementChildren(node)) {
      if (child.namespaceUri === W_NS && ZERO_WIDTH_RUN_CHILDREN.has(child.localName)) {
        if (child.localName === 'commentReference') {
          const id = attributeOf(child, 'id', W_NS);
          if (id !== undefined) out.markers.add(`commentReference:${id}`);
        }
        if (child.localName !== 'rPr') leaf.pieces.push({ child, offset: -1 });
        continue;
      }
      if (
        child.namespaceUri === W_NS &&
        (child.localName === 't' || child.localName === 'delText')
      ) {
        const text = textOf(child);
        for (let i = 0; i < text.length; i++) {
          const piece: Piece = { child, offset: i };
          piece.token = pushToken(text[i]!, info, leaf, piece, hidden, out);
          leaf.pieces.push(piece);
        }
        continue;
      }
      const piece: Piece = { child, offset: -1 };
      piece.token = pushToken(objectKey(child), info, leaf, piece, hidden, out);
      leaf.pieces.push(piece);
    }
    if (hidden && view === 'accepted') out.events.push({ type: 'leaf', leaf });
    return;
  }
  // Math, unknown extensions, and other inline content: one object token.
  leaf.token = pushToken(objectKey(node), info, leaf, undefined, hidden, out);
  if (hidden && view === 'accepted') out.events.push({ type: 'leaf', leaf });
}

function pushToken(
  key: string,
  paragraph: ParagraphInfo,
  leaf: Leaf,
  piece: Piece | undefined,
  hidden: boolean,
  out: TokenizedPart
): Token {
  const token: Token = { key, paragraph, leaf, ...(piece ? { piece } : {}), isMark: false, hidden };
  out.tokens.push(token);
  // A hidden original token is part of its deleted leaf, which is one event.
  if (!hidden) out.events.push({ type: 'token', token });
  return token;
}
