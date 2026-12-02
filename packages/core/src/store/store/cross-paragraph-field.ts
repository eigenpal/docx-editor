// Complex fields around a node, also across paragraphs (issue 2249).
//
// A complex field is `w:fldChar` begin, the instruction, `w:fldChar` separate, the result, and
// `w:fldChar` end (`CT_FldChar`, ECMA-376 Part 1, 17.16.18). Its characters can sit in
// different paragraphs. The per-paragraph field spans (`atomicFieldSpansOf`) see only the
// fields that a paragraph opens and closes. This walk carries the field nesting depth from
// paragraph to paragraph. A tracked swap refuses a node at any depth above zero: in a field's
// instruction or in its result, because the field owns both.
//
// The depth is a count, so deep nesting cannot overflow it. Field characters inside tracked
// deletions count too, so a deleted `begin` pairs with its own `end` and never closes an
// enclosing field early. An `end` with no open field is ignored. Drawing content is a separate
// story and is skipped. `w:fldSimple` (17.16.19) holds its result as children; callers check
// its ancestors.

import { fldCharType } from '../package/field-nodes.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';

const MAX_DEPTH = 64;

/** Drawing content: a separate story, not in the text flow of the paragraph. */
function skipped(node: OoxmlElement): boolean {
  if (node.kind === 'drawing' || node.kind === 'anchoredDrawing') return true;
  return (
    node.kind === 'generic' &&
    (node.localName === 'pict' ||
      node.localName === 'object' ||
      node.localName === 'AlternateContent' ||
      node.localName === 'txbxContent')
  );
}

/** The field depth after one `w:fldChar`. */
function step(depth: number, node: OoxmlNode): number {
  const type = fldCharType(node);
  if (type === 'begin') return depth + 1;
  if (type === 'end') return Math.max(0, depth - 1);
  return depth;
}

const carriedByRoot = new WeakMap<OoxmlElement, Map<string, number>>();

/** The field depth at the start of each paragraph of `part`, for the paragraphs inside one. */
function carriedDepths(part: OoxmlPart): Map<string, number> {
  const cached = carriedByRoot.get(part.root);
  if (cached) return cached;
  const carried = new Map<string, number>();
  let depth = 0;
  const walk = (node: OoxmlNode, level: number): void => {
    if (node.kind === 'textValue' || level > MAX_DEPTH || skipped(node)) return;
    if (node.kind === 'paragraph' && depth > 0) carried.set(node.id, depth);
    if (fldCharType(node) !== null) {
      depth = step(depth, node);
      return;
    }
    for (const child of node.children) walk(child, level + 1);
  };
  walk(part.root, 0);
  carriedByRoot.set(part.root, carried);
  return carried;
}

/** How many complex fields earlier paragraphs leave open at the start of `paragraphId`. */
export function carriedFieldDepth(part: OoxmlPart, paragraphId: string): number {
  return carriedDepths(part).get(paragraphId) ?? 0;
}

/** Per paragraph node: the ids of the nodes with a complex field open before them. */
const fieldNodes = new WeakMap<OoxmlElement, { carried: number; inside: ReadonlySet<string> }>();

/**
 * The ids of the nodes in `paragraph` with a complex field open before them, walked once per
 * paragraph node and carried depth, so a listing reads each paragraph once, not once per object.
 */
function nodesInField(part: OoxmlPart, paragraph: OoxmlElement): ReadonlySet<string> {
  const carried = carriedDepths(part).get(paragraph.id) ?? 0;
  const known = fieldNodes.get(paragraph);
  if (known && known.carried === carried) return known.inside;
  const inside = new Set<string>();
  let depth = carried;
  const walk = (node: OoxmlNode, level: number): void => {
    if (depth > 0) inside.add(node.id);
    if (node.kind !== 'textValue' && level <= MAX_DEPTH && !skipped(node)) {
      if (fldCharType(node) !== null) depth = step(depth, node);
      else for (const child of node.children) walk(child, level + 1);
    }
  };
  walk(paragraph, 0);
  fieldNodes.set(paragraph, { carried, inside });
  return inside;
}

/**
 * Whether a complex field is open at `nodeId` in `paragraph`: before the node, or with
 * `edge: 'after'`, right after it. The depth starts from the fields that earlier paragraphs
 * leave open.
 */
export function inComplexField(
  part: OoxmlPart,
  paragraph: OoxmlElement,
  nodeId: string,
  edge: 'before' | 'after' = 'before'
): boolean {
  if (edge === 'before') return nodesInField(part, paragraph).has(nodeId);
  let depth = carriedDepths(part).get(paragraph.id) ?? 0;
  const found = { depth: -1 };
  const walk = (node: OoxmlNode, level: number): void => {
    if (node.kind !== 'textValue' && level <= MAX_DEPTH && !skipped(node)) {
      if (fldCharType(node) !== null) depth = step(depth, node);
      else for (const child of node.children) walk(child, level + 1);
    }
    if (node.id === nodeId) found.depth = depth;
  };
  walk(paragraph, 0);
  return found.depth > 0;
}
