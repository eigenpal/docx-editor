// What a field result holds besides the text a search shows.
//
// A field is one unit in the model, so replacing a match on its result removes the whole field.
// A picture, an equation, a symbol, or a note reference in that result is not in the matched
// text, and a pending tracked change can hide it from the reader. The editor's `replaceMatch` and
// the automation range edits refuse such a field in place of removing the object with the text.

import { isFldChar, isFldSimple } from '../package/field-nodes.ts';
import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type { OoxmlNode, OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import { insertionAuthor, insideDeletion } from './tree-op-retraction.ts';
import { paragraphOffsetIndex } from './tree-op-segments.ts';

/**
 * Elements that hold result content. `w:fldSimple` (CT_SimpleField, ECMA-376 Part 1 §17.16.19)
 * takes any inline content, and a tracked change inside it wraps runs: `w:ins` (§17.13.5.18) and
 * `w:del` (§17.13.5.14), both CT_RunTrackChange, and their move forms.
 */
const CONTAINERS: ReadonlySet<string> = new Set([
  'r',
  'hyperlink',
  'fldSimple',
  'smartTag',
  'customXml',
  'sdt',
  'sdtContent',
  'dir',
  'bdo',
  'ins',
  'del',
  'moveFrom',
  'moveTo',
]);

/** Text, field chrome, properties, and range markers: nothing here is an object. */
const NOT_OBJECTS: ReadonlySet<string> = new Set([
  't',
  'delText',
  'tab',
  'ptab',
  'br',
  'cr',
  'pgNum',
  'noBreakHyphen',
  'softHyphen',
  'lastRenderedPageBreak',
  'proofErr',
  'fldChar',
  'instrText',
  'delInstrText',
  'fldData',
  'rPr',
  'sdtPr',
  'sdtEndPr',
  'smartTagPr',
  'customXmlPr',
  'bookmarkStart',
  'bookmarkEnd',
  'commentRangeStart',
  'commentRangeEnd',
  'permStart',
  'permEnd',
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
]);

/** Whether a node is or holds an object that goes with it. Unknown content counts as one. */
function holdsObject(
  node: OoxmlNode,
  stack: readonly OoxmlNode[],
  author: string | null,
  symbolsAreText: boolean
): boolean {
  if (node.kind === 'textValue') return false;
  if (node.namespaceUri === WML_NAMESPACE_URI) {
    if (CONTAINERS.has(node.localName)) {
      const inner = [...stack, node];
      return node.children.some((child) => holdsObject(child, inner, author, symbolsAreText));
    }
    if (NOT_OBJECTS.has(node.localName)) return false;
    if (symbolsAreText && node.localName === 'sym') return false;
  }
  return author === null || (!insideDeletion(stack) && insertionAuthor(stack) === author);
}

/**
 * Whether deleting `[start, end)` removes a field together with an object in its result.
 *
 * A tracked deletion by `author` removes only what is in that author's own pending insertion
 * (`w:ins`, §17.13.5.18), around the field or in its result. The rest stays as a proposal.
 * `author` is `null` for an untracked deletion, which removes the whole range.
 * `symbolsAreText` is for a caller whose range text shows a symbol (`w:sym`, CT_Sym, §17.3.3.30)
 * as a character, so the symbol is not hidden from it.
 */
export function rangeRemovesFieldObject(
  paragraph: OoxmlParagraphNode,
  start: number,
  end: number,
  author: string | null,
  symbolsAreText = false
): boolean {
  const removed = new Set<string>();
  for (const segment of paragraphOffsetIndex(paragraph).segments) {
    if (segment.start >= end || segment.end <= start) continue;
    if (!isFldSimple(segment.node) && !isFldChar(segment.node, 'begin')) continue;
    for (const id of segment.removeNodeIds ?? []) removed.add(id);
  }
  if (removed.size === 0) return false;
  const visit = (node: OoxmlNode, stack: readonly OoxmlNode[]): boolean => {
    if (node.kind === 'textValue') return false;
    if (removed.has(node.id)) return holdsObject(node, stack, author, symbolsAreText);
    const inner = [...stack, node];
    return node.children.some((child) => visit(child, inner));
  };
  return paragraph.children.some((child) => visit(child, []));
}

/**
 * Whether a tracked deletion has no form for this simple field.
 *
 * `w:del` (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.14) cannot hold `w:fldSimple`
 * (CT_SimpleField, §17.16.19), so the field is struck in its complex form, around the runs of its
 * result. A nested field, a link, a bookmark, or another wrapper in the result has no such form.
 */
export function simpleFieldRefusesStrike(node: OoxmlNode): boolean {
  return (
    isFldSimple(node) &&
    node.kind !== 'textValue' &&
    node.children.some(
      (child) =>
        child.kind !== 'run' &&
        !(
          child.kind !== 'textValue' &&
          child.namespaceUri === WML_NAMESPACE_URI &&
          child.localName === 'fldData'
        )
    )
  );
}

/**
 * Whether `[start, end)` covers a simple field that a tracked deletion refuses, also one inside
 * the result of another field that goes with it.
 */
export function rangeRefusesFieldStrike(
  paragraph: OoxmlParagraphNode,
  start: number,
  end: number
): boolean {
  const removed = new Set<string>();
  for (const segment of paragraphOffsetIndex(paragraph).segments) {
    if (segment.start < start || segment.end > end) continue;
    for (const id of segment.removeNodeIds ?? []) removed.add(id);
  }
  if (removed.size === 0) return false;
  const refuses = (node: OoxmlNode): boolean =>
    node.kind !== 'textValue' &&
    ((removed.has(node.id) && simpleFieldRefusesStrike(node)) || node.children.some(refuses));
  return paragraph.children.some(refuses);
}
