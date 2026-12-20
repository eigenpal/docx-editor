// A body range edit while the document opens in slices (paginated-surface seam).
//
// A range plan reads each w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) text from the layout. During a
// progressive open the layout covers a prefix of the w:body (CT_Body, §17.2.2) only. An endpoint
// past that prefix has no layout text and no place in the layout order. The safe answer was to
// lay out the whole body first, which takes seconds on a long document.
//
// This module proves a narrower case without layout: each w:p in the range that the prefix does
// not hold is plain text whose model text is exactly its laid-out text. The plan then reads the
// canonical store order and the model text of those paragraphs. Any other shape returns null,
// and the caller settles the layout as before.
import { findNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import { paragraphModelTextOf } from '../store/store/paragraph-model-text.ts';
import { RIGHT_TO_LEFT_LETTER } from '../layout/rtl-letter.ts';
import { indexPositions } from '../layout/document-order.ts';
import type { RevisionAuthorFilter, RevisionDisplayMode } from '../layout/revision-projection.ts';

/**
 * w:pPr (CT_PPr, §17.3.1.26) children that change neither the text nor its display order.
 * w:numPr (§17.3.1.19) adds a list marker, and w:sectPr ends a section: both settle.
 */
const PLAIN_PARAGRAPH_PROPERTIES = new Set([
  'pStyle',
  'keepNext',
  'keepLines',
  'pageBreakBefore',
  'widowControl',
  'spacing',
  'ind',
  'jc',
  'contextualSpacing',
  'outlineLvl',
]);

/**
 * w:rPr (CT_RPr, §17.3.2.28) children that keep every character displayed as written. Not
 * w:vanish (§17.3.2.41), w:specVanish (§17.3.2.36), w:webHidden (§17.3.2.44), w:caps
 * (§17.3.2.5), w:smallCaps (§17.3.2.33), tracked changes, or anything else.
 */
const PLAIN_RUN_PROPERTIES = new Set([
  'rStyle',
  'rFonts',
  'b',
  'bCs',
  'i',
  'iCs',
  'u',
  'strike',
  'dstrike',
  'color',
  'sz',
  'szCs',
  'highlight',
  'lang',
  'noProof',
  'kern',
  'spacing',
  'shd',
]);

/**
 * w:rPr children that keep each character and its offset as written, for a collapsed caret.
 * w:caps (§17.3.2.5) and w:smallCaps (§17.3.2.33) change the display only, not the characters.
 * A range over them still lays out the rest of the body, as `pendingRangeTexts` requires.
 */
const CARET_RUN_PROPERTIES = new Set([...PLAIN_RUN_PROPERTIES, 'caps', 'smallCaps']);

type TextUse = 'range' | 'caret' | 'collapse';
const runProperties = {
  range: PLAIN_RUN_PROPERTIES,
  caret: CARET_RUN_PROPERTIES,
  collapse: PLAIN_RUN_PROPERTIES,
};

// A w:styles part (CT_Styles, ECMA-376 Part 1 §17.7.4.18) can hide text or add list
// markers. Read it once for text and motion. Capitals can change range text alone.
const stylesChecked = new WeakMap<object, Record<TextUse, boolean>>();
function plainStyles(styles: OoxmlPart | undefined, use: TextUse): boolean {
  if (!styles) return true;
  const known = stylesChecked.get(styles.root);
  if (known) return known[use];
  const plain = { range: true, caret: true, collapse: true };
  function inspect(node: OoxmlNode): void {
    if (node.kind === 'textValue') return;
    switch (node.localName) {
      // w:bidi (§17.3.1.6) and w:rtl (§17.3.2.30) use CT_OnOff. They can
      // reverse the visual selection edges without changing text offsets.
      case 'bidi':
      case 'rtl':
        plain.collapse = false;
        break;
      case 'caps':
      case 'smallCaps':
        plain.range = false;
        break;
      case 'vanish':
      case 'specVanish':
      case 'webHidden':
      case 'numPr':
      case 'del':
      case 'ins':
      case 'moveFrom':
      case 'moveTo':
        plain.caret = plain.range = false;
        return;
    }
    for (const child of node.children) {
      inspect(child);
      if (!plain.caret) return;
    }
  }
  inspect(styles.root);
  plain.collapse &&= plain.range;
  stylesChecked.set(styles.root, plain);
  return plain[use];
}

function plainProperties(node: OoxmlNode, allowed: ReadonlySet<string>): boolean {
  if (node.kind === 'textValue') return false;
  return node.children.every((child) => child.kind !== 'textValue' && allowed.has(child.localName));
}

/**
 * A w:p whose model text is its displayed text: w:r (CT_R, §17.3.2.25) runs that hold only
 * w:t (CT_Text, §17.3.3.31) and w:tab (§17.3.3.32), with w:bookmarkStart (§17.13.6.2),
 * w:bookmarkEnd (§17.13.6.1) and w:proofErr (CT_ProofErr, §17.13.8.1) between them.
 */
function plainParagraph(node: OoxmlNode, use: TextUse, deletions?: OoxmlNode[]): boolean {
  if (node.kind !== 'paragraph') return false;
  for (const child of node.children) {
    switch (child.kind) {
      case 'paragraphProperties':
        for (const property of child.children) {
          if (property.kind === 'runProperties') {
            if (!plainProperties(property, runProperties[use])) return false;
          } else if (!PLAIN_PARAGRAPH_PROPERTIES.has(property.localName)) return false;
        }
        break;
      case 'run':
        if (!plainRun(child, use, 'text')) return false;
        break;
      // w:ins (CT_RunTrackChange, §17.13.5.18) holds w:r with w:t; w:del (§17.13.5.14) holds
      // w:r with w:delText (CT_Text, §17.3.3.7). Only a caller whose view shows every
      // revision supplies a list for deletions at their model offsets.
      case 'revisionInsert':
      case 'revisionDelete':
        if (!deletions) return false;
        if (child.kind === 'revisionDelete') deletions.push(child);
        for (const run of child.children) {
          const text = child.kind === 'revisionInsert' ? 'text' : 'deletedText';
          if (run.kind !== 'run' || !plainRun(run, use, text)) return false;
        }
        break;
      case 'bookmarkStart':
      case 'bookmarkEnd':
        break;
      default:
        if (child.kind !== 'generic' || child.localName !== 'proofErr') return false;
    }
  }
  return true;
}

function plainRun(run: OoxmlNode, use: TextUse, text: string): boolean {
  if (run.kind === 'textValue') return false;
  for (const item of run.children) {
    if (item.kind === 'runProperties') {
      if (!plainProperties(item, runProperties[use])) return false;
    } else if (
      use === 'collapse' &&
      item.kind === 'drawing' &&
      item.children.some((child) => child.kind === 'inlineDrawing')
    ) {
      // After a picture insert, Left or Right collapses the selected w:drawing
      // (CT_Drawing, §17.3.3.9). Its wp:inline (CT_Inline, §20.4.2.8) takes one
      // position in the surrounding text. Range edits still need its layout.
      continue;
    } else if (item.kind === 'hardBreak' && use === 'caret') {
      // A w:br (CT_Br, ECMA-376 Part 1 §17.3.3.1) takes one caret offset, including a
      // leading column or page break. A range still needs its placement in the layout.
      continue;
    } else if (item.kind !== text && item.kind !== 'tab') return false;
  }
  return true;
}

/**
 * The view paints every w:ins (§17.13.5.18) and w:del (§17.13.5.14) character at its model
 * offset. Only All Markup does, and only when no reviewer filter resolves a revision and no
 * deletion mark hides its text or paints a "^" or "#" in its place.
 */
export function revisionTextKept(
  mode: RevisionDisplayMode,
  filter: RevisionAuthorFilter | undefined
): boolean {
  if (mode !== 'all-markup') return false;
  if (!filter) return true;
  if (filter.hiddenAuthors.size > 0 || filter.includes || filter.includesNode) return false;
  if (filter.excludedNodeMode || filter.resolvedMarkup || (filter.unlisted?.sites.size ?? 0) > 0)
    return false;
  const mark = filter.revisionMarkup?.deletions.mark;
  return mark !== 'hidden' && mark !== 'caret' && mark !== 'pound';
}

export interface PendingRangeInput {
  readonly part: OoxmlPart;
  readonly styles: OoxmlPart | undefined;
  /** The canonical w:p order of the body story. */
  readonly storeOrder: readonly string[];
  /** The layout's w:p order, which covers the opening prefix only. */
  readonly layoutOrder: readonly string[];
  readonly anchorId: string;
  readonly headId: string;
}

/**
 * The model text of each w:p in the range that the opening prefix does not hold, or null when
 * the range needs the settled layout. The last paragraph of the prefix counts as not held: the
 * prefix can end inside it.
 */
export function pendingRangeTexts(input: PendingRangeInput): ReadonlyMap<string, string> | null {
  const { part, storeOrder, layoutOrder } = input;
  if (!plainStyles(input.styles, 'range') || layoutOrder.length > storeOrder.length) return null;
  // The prefix must be the store's own order, or store positions say nothing about layout ones.
  for (let index = 0; index < layoutOrder.length; index += 1) {
    if (layoutOrder[index] !== storeOrder[index]) return null;
  }
  const positions = indexPositions(storeOrder);
  const a = positions.get(input.anchorId);
  const b = positions.get(input.headId);
  if (a === undefined || b === undefined) return null;
  const held = layoutOrder.length - 1;
  const last = Math.max(a, b);
  if (last < held) return null;
  const texts = new Map<string, string>();
  for (let index = Math.max(Math.min(a, b), held, 0); index <= last; index += 1) {
    const id = storeOrder[index]!;
    const paragraph = findNode(part, id);
    if (
      !paragraph ||
      !plainParagraph(paragraph, 'range') ||
      parentNodeOf(part, id)?.kind !== 'body'
    ) {
      return null;
    }
    if (paragraph.kind !== 'paragraph') return null;
    texts.set(id, paragraphModelTextOf(paragraph));
  }
  return texts;
}

/**
 * A caret in a plain w:tc (CT_Tc, ECMA-376 Part 1 §17.4.65) of a body w:tbl
 * (CT_Tbl, §17.4.37) also addresses the text of one paragraph. Check only
 * its parents. Cell and row properties precede content in CT_Tc and CT_Row
 * (w:tr, §17.4.78). Leave w:tcPr (CT_TcPr, §17.4.69) and w:trPr (CT_TrPr,
 * §17.4.81) to layout, including merged cells and tracked row deletions.
 */
function directCaretParagraph(part: OoxmlPart, paragraphId: string): boolean {
  const parent = parentNodeOf(part, paragraphId);
  if (parent?.kind === 'body') return true;
  if (parent?.kind !== 'tableCell' || parent.children[0]?.kind !== 'paragraph') return false;
  const row = parentNodeOf(part, parent.id);
  if (row?.kind !== 'tableRow' || row.children[0]?.kind !== 'tableCell') return false;
  const table = parentNodeOf(part, row.id);
  return table?.kind === 'table' && parentNodeOf(part, table.id)?.kind === 'body';
}

/**
 * The model text of one body w:p for a collapsed caret, or null when it needs the layout.
 *
 * A caret that automation puts past the opening prefix has no layout text. Backspace, Delete
 * and typing at it address model offsets, so plain text with w:caps or w:smallCaps is enough.
 * Undefined means that the body part does not hold the paragraph: another story owns it.
 *
 * `allMarkup` says that the view shows every revision with no author filter. Then w:ins
 * (§17.13.5.18) and w:del (§17.13.5.14) of plain runs keep their model text, as Suggesting
 * mode writes them at the first keystroke. Any other view hides some text, so it needs layout.
 */
export function pendingCaretText(
  part: OoxmlPart,
  styles: OoxmlPart | undefined,
  paragraphId: string,
  allMarkup = false
): PendingCaretText | null | undefined {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph) return undefined;
  if (paragraph.kind !== 'paragraph' || !plainStyles(styles, 'caret')) return null;
  if (!directCaretParagraph(part, paragraphId)) return null;
  const deletions: OoxmlNode[] | undefined = allMarkup ? [] : undefined;
  if (!plainParagraph(paragraph, 'caret', deletions)) return null;
  if (!deletions?.length) return { text: paragraphModelTextOf(paragraph), deleted: NO_RANGES };

  // Read the same offsets as the edit plan. The index supplies both the w:del
  // (CT_RunTrackChange, §17.13.5.14) spans and the segments for paragraphModelTextOf.
  const index = paragraphOffsetIndex(paragraph);
  const deleted: { start: number; end: number }[] = [];
  for (const node of deletions) {
    const span = index.spanOf(node);
    if (!span) return null;
    if (span.start === span.end) continue;
    const previous = deleted.at(-1);
    if (previous && span.start === previous.end) previous.end = span.end;
    else deleted.push({ start: span.start, end: span.end });
  }
  const text = paragraphModelTextOf(paragraph);
  return index.length === text.length ? { text, deleted } : null;
}

/** A plain w:p's model text, and the model ranges of its w:del (§17.13.5.14) text. */
export interface PendingCaretText {
  readonly text: string;
  /** Sorted, with touching ranges merged, as the layout reports them. */
  readonly deleted: readonly { readonly start: number; readonly end: number }[];
}

/** Whether `offset` lies strictly inside deleted text, where an insert moves past it. */
export function insideDeletion(caret: PendingCaretText, offset: number): boolean {
  return caret.deleted.some((range) => offset > range.start && offset < range.end);
}

const NO_RANGES: PendingCaretText['deleted'] = Object.freeze([]);

/**
 * A collapsed selection in one plain w:p (CT_P, §17.3.1.22) needs only its
 * logical endpoints if every run reads left to right. Use the same letter
 * test as layout. Leave bidi controls and supplementary RTL scripts to layout.
 */
export function pendingLeftToRight(
  part: OoxmlPart,
  styles: OoxmlPart | undefined,
  paragraphId: string
): boolean {
  const paragraph = findNode(part, paragraphId);
  if (paragraph?.kind !== 'paragraph' || parentNodeOf(part, paragraphId)?.kind !== 'body')
    return false;
  if (!plainStyles(styles, 'collapse') || !plainParagraph(paragraph, 'collapse')) return false;
  const text = paragraphModelTextOf(paragraph);
  return (
    !RIGHT_TO_LEFT_LETTER.test(text) &&
    !/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u{10800}-\u{10fff}\u{1e800}-\u{1efff}]/u.test(text)
  );
}
