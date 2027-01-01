import { mayHoldEastAsianText } from './font-slot-classes.ts';
import { W14_NAMESPACE_URI } from './ooxml-shared.ts';
import type { OoxmlAttribute, OoxmlElement, OoxmlNode } from './ooxml-tree.ts';
import { MAX_XML_DEPTH } from './xml-reader.ts';

export const FIELD = 1;
export const BOOKMARK = 2;
export const NESTED_PARAGRAPH = 4;
export const LINK = 8;
export const DRAWING = 16;
export const DESCENDANT_ID = 32;
export const MOVE_START = 64;
export const MOVE_NODE = 128;
export const CONTROL = 256;
export const BREAK = 512;
export const SYMBOL = 1024;
export const POSITIONAL_TAB = 2048;
export const RUBY = 4096;
/** Every flag: the answer for a node that is not a paragraph, or a scan that gave up. */
const ALL =
  FIELD |
  BOOKMARK |
  NESTED_PARAGRAPH |
  LINK |
  DRAWING |
  DESCENDANT_ID |
  MOVE_START |
  MOVE_NODE |
  CONTROL |
  BREAK |
  SYMBOL |
  POSITIONAL_TAB |
  RUBY;

// The next flags stay out of `paragraphContentFlags`: its callers read a zero as "no special
// content", and none of these is special to them. Read them with `knownNodeFacts`.
/** An ordinary tab in a run. */
export const TAB = 8192;
/** A w:footnoteReference or w:endnoteReference (CT_FtnEdnRef, §§17.11.14, 17.11.7). */
export const NOTE_REFERENCE = 16384;
/**
 * An element that can move a list number: a paragraph mark revision (CT_TrackChange,
 * §§17.13.5.15, 17.13.5.20, 17.13.5.21, 17.13.5.26) or a w:pPrChange (CT_PPrChange, §17.13.5.29).
 */
export const MARK_CHANGE = 32768;
/** An element with a w14:paraId (MS-DOCX §2.6.2.3). */
export const PARAGRAPH_ID = 65536;
/** A w:pPr (CT_PPr, §17.3.1.26) among the children; only between a node and its parent. */
export const PROPERTIES = 131072;
/** Text with a character that takes the eastAsia slot of w:rFonts (CT_Fonts, §17.3.2.26). */
export const EAST_ASIAN_TEXT = 262144;
/** Every flag there is. */
export const EVERY_FLAG = ALL | TAB | NOTE_REFERENCE | MARK_CHANGE | PARAGRAPH_ID | EAST_ASIAN_TEXT;
export const PARAGRAPH_FLAG_NODE_LIMIT = 4096;

// w:moveFrom, w:moveTo (CT_RunTrackChange, §§17.13.5.22, 17.13.5.25),
// w:moveFromRangeEnd, w:moveToRangeEnd (CT_MarkupRange, §§17.13.5.23,
// 17.13.5.27) and their starts (CT_MoveBookmark, §§17.13.5.24, 17.13.5.28).
export function isMoveKind(kind: OoxmlNode['kind']): boolean {
  return (
    kind === 'moveFromRangeStart' ||
    kind === 'moveToRangeStart' ||
    kind === 'moveFromRangeEnd' ||
    kind === 'moveToRangeEnd' ||
    kind === 'revisionMoveFrom' ||
    kind === 'revisionMoveTo'
  );
}

/** What each element name sets, in every namespace. {@link kindFlags} adds what a kind sets. */
const NAME_FLAGS: ReadonlyMap<string, number> = new Map([
  // w:fldChar (CT_FldChar, §17.16.18), w:fldSimple (CT_SimpleField, §17.16.19)
  ['fldChar', FIELD],
  ['fldSimple', FIELD],
  // A w:br (CT_Br, §17.3.3.1) can move the text after a bookmark.
  // Include breaks inside saved field results, even in an atomic field.
  ['br', BREAK],
  // CT_Bookmark, §17.13.6.2
  ['bookmarkStart', BOOKMARK],
  // w:drawing (CT_Drawing, §17.3.3.9), w:object (CT_Object, §17.3.3.19),
  // and legacy or alternate representations all require the drawing walk.
  ['drawing', DRAWING],
  ['AlternateContent', DRAWING],
  ['pict', DRAWING],
  ['object', DRAWING],
  // w:hyperlink, CT_Hyperlink, §17.16.22
  ['hyperlink', LINK],
  ['p', NESTED_PARAGRAPH],
  // A w:txbxContent (CT_TxbxContent, §20.4.2.38) is a nested story even with no
  // w:p yet, so the text box scan can trust a negative answer.
  ['txbxContent', NESTED_PARAGRAPH],
  // A w:sym (CT_Sym, §17.3.3.30) names a face apart from w:rFonts.
  ['sym', SYMBOL],
  // A copy of the label alone would lose w:ruby (CT_Ruby, §17.3.3.25).
  ['ruby', RUBY],
  // A w:ptab (CT_PTab, §17.3.3.23) takes no model offset, so a deletion looks for it.
  ['ptab', POSITIONAL_TAB],
  ['tab', TAB],
  // Include generic w:sdt wrappers (CT_SdtRun, §17.5.2.31 and
  // CT_SdtBlock, §17.5.2.29) in the negative test for controls.
  ['sdt', CONTROL],
  ['footnoteReference', NOTE_REFERENCE],
  ['endnoteReference', NOTE_REFERENCE],
  ['ins', MARK_CHANGE],
  ['del', MARK_CHANGE],
  ['moveFrom', MARK_CHANGE],
  ['moveTo', MARK_CHANGE],
  ['pPrChange', MARK_CHANGE],
]);

/** The flags of an element's name and attributes, whatever kind it reads to. */
export function elementFlags(localName: string, attributes: readonly OoxmlAttribute[]): number {
  let found = NAME_FLAGS.get(localName) ?? 0;
  for (let index = 0; index < attributes.length; index += 1) {
    const attribute = attributes[index]!;
    // A story revision site needs w:id, for example w:ins and w:del
    // (CT_RunTrackChange, ECMA-376 Part 1, 17.13.5.18 and 17.13.5.14).
    // Include all namespaces and names. A false positive only costs a full scan.
    if (attribute.localName === 'id') found |= DESCENDANT_ID;
    // A run w:tab (CT_Empty, §17.3.3.32) is content. A w:tab in w:tabs (CT_TabStop,
    // §17.3.1.37) is a stop definition, and its w:pos is required.
    else if (attribute.localName === 'pos') found &= ~TAB;
    else if (attribute.localName === 'paraId' && attribute.namespaceUri === W14_NAMESPACE_URI)
      found |= PARAGRAPH_ID;
  }
  return found;
}

/** The flags of a text node. */
export function textFlags(value: string): number {
  return mayHoldEastAsianText(value) ? EAST_ASIAN_TEXT : 0;
}

/** The flags that depend on the kind an element read to. */
export function kindFlags(kind: OoxmlNode['kind']): number {
  switch (kind) {
    case 'table':
      return NESTED_PARAGRAPH;
    case 'contentControl':
      return CONTROL;
    // The numbering scan needs every w:pPr (CT_PPr, §17.3.1.26).
    case 'paragraphProperties':
      return PROPERTIES;
    // The move scan also handles markers without an id. w:moveFromRangeStart
    // and w:moveToRangeStart use CT_MoveBookmark (Part 1, 17.13.5.24 and 17.13.5.28).
    case 'moveFromRangeStart':
    case 'moveToRangeStart':
      return MOVE_START | MOVE_NODE;
    default:
      return isMoveKind(kind) ? MOVE_NODE : 0;
  }
}

/**
 * Add what one child holds to what its earlier siblings hold. A paragraph has one w:pPr as a
 * direct child. A second one, like one at any other depth, belongs to a nested paragraph.
 */
export function joinFlags(siblings: number, child: number): number {
  return siblings & child & PROPERTIES ? siblings | child | NESTED_PARAGRAPH : siblings | child;
}

/** What an element's parent sees of it: its own flags, and what it holds. */
export function flagsForParent(own: number, held: number): number {
  return held & PROPERTIES ? own | (held & ~PROPERTIES) | NESTED_PARAGRAPH : own | held;
}

/** What is known about everything under one immutable node. */
export interface NodeFacts {
  readonly flags: number;
  /**
   * One `w:rFonts` (CT_Fonts, ECMA-376 Part 1, 17.3.2.26) for each distinct attribute list, in
   * the order the reader met them. Null when there are too many to list or one is not plain, and
   * undefined when nobody collected them.
   */
  readonly fonts?: readonly OoxmlElement[] | null;
}
const facts = new WeakMap<OoxmlNode, NodeFacts>();
/** One record for each answer of the scan below. Most paragraphs share a few. */
const scanned = new Map<number, NodeFacts>();

/**
 * Keep what the XML reader learned about `block` while it built it (`block-facts.ts`). The
 * first scans of an opened document then do not walk it.
 */
export function noteNodeFacts(block: OoxmlNode, known: NodeFacts): void {
  facts.set(block, known);
}

/**
 * What the reader or an earlier scan learned about `block`. A node that an edit rebuilt has
 * nothing: ask its children.
 */
export function knownNodeFacts(block: OoxmlNode): NodeFacts | undefined {
  return facts.get(block);
}

/**
 * Whether nothing under `block` has one of the `wanted` flags, by a scan already done. The flags
 * of `block` itself do not count.
 */
export function knownToOmit(block: OoxmlNode, wanted: number): boolean {
  const known = facts.get(block);
  return known !== undefined && (known.flags & wanted) === 0;
}

/** Every flag of a paragraph, {@link TAB} and later ones included. */
export function paragraphFlags(paragraph: OoxmlNode): number {
  const known = facts.get(paragraph);
  if (known !== undefined) return known.flags;
  let left = PARAGRAPH_FLAG_NODE_LIMIT;
  function held(node: OoxmlNode, depth: number): number {
    if (node.kind === 'textValue') return 0;
    let found = 0;
    for (const child of node.children) {
      if (--left < 0 || depth > MAX_XML_DEPTH) return EVERY_FLAG;
      if (child.kind === 'textValue') {
        found |= textFlags(child.value);
        continue;
      }
      const own = elementFlags(child.localName, child.attributes) | kindFlags(child.kind);
      found = joinFlags(found, flagsForParent(own, held(child, depth + 1)));
      if ((found & EVERY_FLAG) === EVERY_FLAG) return EVERY_FLAG;
    }
    return found;
  }
  const found = held(paragraph, 1) & ~PROPERTIES;
  let record = scanned.get(found);
  if (record === undefined) scanned.set(found, (record = Object.freeze({ flags: found })));
  facts.set(paragraph, record);
  return found;
}

/**
 * The field, reference, review and font scans share this negative test on immutable
 * w:p (CT_P, ECMA-376 Part 1, 17.3.1.22). Include generic and foreign names:
 * a positive answer always leaves interpretation to the original reader.
 * On a large or deep subtree give up the shortcut, never truncate a scan.
 */
export function paragraphContentFlags(paragraph: OoxmlNode): number {
  return paragraph.kind === 'paragraph' ? paragraphFlags(paragraph) & ALL : ALL;
}

/**
 * Whether the paragraph can hold a tab or a drawing, from the one memoized walk above. A walk
 * that gave up answers true.
 */
export function paragraphHoldsTabOrDrawing(paragraph: OoxmlNode): boolean {
  return (
    paragraph.kind !== 'paragraph' ||
    (paragraphFlags(paragraph) & (DRAWING | POSITIONAL_TAB | TAB)) !== 0
  );
}
