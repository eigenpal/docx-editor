import type { OoxmlNode } from './ooxml-tree.ts';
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
const flags = new WeakMap<OoxmlNode, number>();
// Kept beside the flags: callers read a zero flag value as "no special content", and an
// ordinary tab is not special to them.
const tabbed = new WeakSet<OoxmlNode>();

/**
 * The field, reference, review and font scans share this negative test on immutable
 * w:p (CT_P, ECMA-376 Part 1, 17.3.1.22). Include generic and foreign names:
 * a positive answer always leaves interpretation to the original reader.
 * On a large or deep subtree give up the shortcut, never truncate a scan.
 */
export function paragraphContentFlags(paragraph: OoxmlNode): number {
  if (paragraph.kind !== 'paragraph') return ALL;
  const known = flags.get(paragraph);
  if (known !== undefined) return known;
  let found = 0;
  let left = PARAGRAPH_FLAG_NODE_LIMIT;
  let hasProperties = false;
  function visit(node: OoxmlNode, depth: number): void {
    if (--left < 0 || depth > MAX_XML_DEPTH) {
      found = ALL;
      return;
    }
    if (node.kind === 'textValue') return;
    // w:fldChar (CT_FldChar, §17.16.18), w:fldSimple (CT_SimpleField, §17.16.19)
    if (node.localName === 'fldChar' || node.localName === 'fldSimple') found |= FIELD;
    // A w:br (CT_Br, §17.3.3.1) can move the text after a bookmark.
    // Include breaks inside saved field results, even in an atomic field.
    else if (node.localName === 'br') found |= BREAK;
    else if (node.localName === 'bookmarkStart')
      found |= BOOKMARK; // CT_Bookmark, §17.13.6.2
    // w:drawing (CT_Drawing, §17.3.3.9), w:object (CT_Object, §17.3.3.19),
    // and legacy or alternate representations all require the drawing walk.
    else if (
      node.localName === 'drawing' ||
      node.localName === 'AlternateContent' ||
      node.localName === 'pict' ||
      node.localName === 'object'
    )
      found |= DRAWING;
    else if (node.localName === 'hyperlink')
      found |= LINK; // w:hyperlink, CT_Hyperlink, §17.16.22
    else if (node.localName === 'p' || node.kind === 'table') found |= NESTED_PARAGRAPH;
    // A w:txbxContent (CT_TxbxContent, §20.4.2.38) is a nested story even with no
    // w:p yet, so the text box scan can trust a negative answer.
    else if (node.localName === 'txbxContent') found |= NESTED_PARAGRAPH;
    // A w:sym (CT_Sym, §17.3.3.30) names a face apart from w:rFonts.
    else if (node.localName === 'sym') found |= SYMBOL;
    // A copy of the label alone would lose w:ruby (CT_Ruby, §17.3.3.25).
    else if (node.localName === 'ruby') found |= RUBY;
    // A w:ptab (CT_PTab, §17.3.3.23) takes no model offset, so a deletion looks for it.
    else if (node.localName === 'ptab') found |= POSITIONAL_TAB;
    // A run w:tab (CT_Empty, §17.3.3.32) is content. A w:tab in w:tabs (CT_TabStop,
    // §17.3.1.37) is a stop definition, and its w:pos is required.
    else if (node.localName === 'tab' && !node.attributes.some((attr) => attr.localName === 'pos'))
      tabbed.add(paragraph);
    // Include generic w:sdt wrappers (CT_SdtRun, §17.5.2.31 and
    // CT_SdtBlock, §17.5.2.29) in the negative test for controls.
    if (node.kind === 'contentControl' || node.localName === 'sdt') found |= CONTROL;
    // A story revision site needs w:id, for example w:ins and w:del
    // (CT_RunTrackChange, ECMA-376 Part 1, 17.13.5.18 and 17.13.5.14).
    // Include all namespaces and names. A false positive only costs a full scan.
    if (!(found & DESCENDANT_ID)) {
      for (const attr of node.attributes) {
        if (attr.localName === 'id') {
          found |= DESCENDANT_ID;
          break;
        }
      }
    }
    // The move scan also handles markers without an id. w:moveFromRangeStart
    // and w:moveToRangeStart use CT_MoveBookmark (Part 1, 17.13.5.24 and 17.13.5.28).
    if (node.kind === 'moveFromRangeStart' || node.kind === 'moveToRangeStart') found |= MOVE_START;
    if (isMoveKind(node.kind)) found |= MOVE_NODE;
    // The numbering scan needs every w:pPr (CT_PPr, §17.3.1.26).
    if (node.kind === 'paragraphProperties') {
      if (depth !== 1 || hasProperties) found |= NESTED_PARAGRAPH;
      hasProperties = true;
    }
    for (const child of node.children) {
      if (found === ALL) break;
      visit(child, depth + 1);
    }
  }
  for (const child of paragraph.children) {
    if (found === ALL) break;
    visit(child, 1);
  }
  flags.set(paragraph, found);
  return found;
}

/**
 * Whether the paragraph can hold a tab or a drawing, from the one memoized walk above. A walk
 * that gave up answers true.
 */
export function paragraphHoldsTabOrDrawing(paragraph: OoxmlNode): boolean {
  return (
    (paragraphContentFlags(paragraph) & (DRAWING | POSITIONAL_TAB)) !== 0 || tabbed.has(paragraph)
  );
}
