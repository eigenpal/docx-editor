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
import { paragraphModelTextOf } from '../store/store/paragraph-model-text.ts';
import { indexPositions } from '../layout/document-order.ts';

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

/** Styles can hide text or add list markers to every paragraph that uses them. */
function stylesNeedLayout(node: OoxmlNode): boolean {
  if (node.kind === 'textValue') return false;
  switch (node.localName) {
    case 'vanish':
    case 'specVanish':
    case 'webHidden':
    case 'caps':
    case 'smallCaps':
    case 'numPr':
    case 'del':
    case 'ins':
    case 'moveFrom':
    case 'moveTo':
      return true;
    default:
      return node.children.some(stylesNeedLayout);
  }
}
const stylesChecked = new WeakMap<object, boolean>();
function plainStyles(styles: OoxmlPart | undefined): boolean {
  if (!styles) return true;
  let known = stylesChecked.get(styles.root);
  if (known === undefined) {
    known = !stylesNeedLayout(styles.root);
    stylesChecked.set(styles.root, known);
  }
  return known;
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
function plainParagraph(node: OoxmlNode): boolean {
  if (node.kind !== 'paragraph') return false;
  for (const child of node.children) {
    switch (child.kind) {
      case 'paragraphProperties':
        for (const property of child.children) {
          if (property.kind === 'runProperties') {
            if (!plainProperties(property, PLAIN_RUN_PROPERTIES)) return false;
          } else if (!PLAIN_PARAGRAPH_PROPERTIES.has(property.localName)) return false;
        }
        break;
      case 'run':
        for (const item of child.children) {
          if (item.kind === 'runProperties') {
            if (!plainProperties(item, PLAIN_RUN_PROPERTIES)) return false;
          } else if (item.kind !== 'text' && item.kind !== 'tab') return false;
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
  if (!plainStyles(input.styles) || layoutOrder.length > storeOrder.length) return null;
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
    if (!paragraph || !plainParagraph(paragraph) || parentNodeOf(part, id)?.kind !== 'body') {
      return null;
    }
    if (paragraph.kind !== 'paragraph') return null;
    texts.set(id, paragraphModelTextOf(paragraph));
  }
  return texts;
}
