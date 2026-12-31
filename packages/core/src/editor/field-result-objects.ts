// What a field result holds besides the text a search shows.
//
// A field is one unit in the model, so replacing a match on its result removes the whole field.
// A picture, an equation, a symbol, or a note reference in that result is not in the matched
// text, and a pending tracked change can hide it from the reader. `replaceMatch` refuses such a
// field in place of removing the object with the text.

import { isFldChar, isFldSimple } from '../store/package/field-nodes.ts';
import { WML_NAMESPACE_URI } from '../store/package/ooxml-shared.ts';
import type { OoxmlNode, OoxmlParagraphNode } from '../store/package/ooxml-tree.ts';
import { insertionAuthor, insideDeletion } from '../store/store/tree-op-retraction.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';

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
function holdsObject(node: OoxmlNode, stack: readonly OoxmlNode[], author: string | null): boolean {
  if (node.kind === 'textValue') return false;
  if (node.namespaceUri === WML_NAMESPACE_URI) {
    if (CONTAINERS.has(node.localName)) {
      const inner = [...stack, node];
      return node.children.some((child) => holdsObject(child, inner, author));
    }
    if (NOT_OBJECTS.has(node.localName)) return false;
  }
  return author === null || (!insideDeletion(stack) && insertionAuthor(stack) === author);
}

/**
 * Whether deleting `[start, end)` removes a field together with an object in its result.
 *
 * A tracked deletion by `author` removes only what is in that author's own pending insertion
 * (`w:ins`, §17.13.5.18), around the field or in its result. The rest stays as a proposal.
 * `author` is `null` for an untracked deletion, which removes the whole range.
 */
export function rangeRemovesFieldObject(
  paragraph: OoxmlParagraphNode,
  start: number,
  end: number,
  author: string | null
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
    if (removed.has(node.id)) return holdsObject(node, stack, author);
    const inner = [...stack, node];
    return node.children.some((child) => visit(child, inner));
  };
  return paragraph.children.some((child) => visit(child, []));
}
