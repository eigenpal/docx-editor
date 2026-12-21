import { MAX_XML_DEPTH } from './xml-reader.ts';
import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';

const MAX_NODES = 4096;

/**
 * A sufficient match for repeated formatting. Compare the ordered child trees
 * exactly, including spaces and nested properties, without allocating a digest.
 * Node ids differ. For a pair of direct revision records, ignore only their
 * attributes. Their historical properties must still match.
 */
export function sameOrderedChildren(
  a: OoxmlElement,
  b: OoxmlElement,
  recordA?: OoxmlElement,
  recordB?: OoxmlElement
): boolean {
  return compareChildren(a, b, { remaining: MAX_NODES }, 0, recordA, recordB);
}

function compareChildren(
  a: OoxmlElement,
  b: OoxmlElement,
  budget: { remaining: number },
  depth: number,
  recordA?: OoxmlElement,
  recordB?: OoxmlElement
): boolean {
  // A miss only costs an independent resolution. Never grow the lookup with
  // an unbounded repeated subtree.
  if (depth > MAX_XML_DEPTH || a.children.length !== b.children.length) return false;
  budget.remaining -= a.children.length;
  if (budget.remaining < 0) return false;
  for (let i = 0; i < a.children.length; i++) {
    const x = a.children[i]!,
      y = b.children[i]!;
    if (!compareNode(x, y, budget, depth, recordA, recordB)) return false;
  }
  return true;
}

/** Compare a run or property node with the same bound as one ordered child. */
export function sameOrderedNode(x: OoxmlNode, y: OoxmlNode): boolean {
  return compareNode(x, y, { remaining: MAX_NODES - 1 }, 0);
}

function compareNode(
  x: OoxmlNode,
  y: OoxmlNode,
  budget: { remaining: number },
  depth: number,
  recordA?: OoxmlElement,
  recordB?: OoxmlElement
): boolean {
  if ((x === recordA) !== (y === recordB)) return false;
  if (x === y) return true;
  if (x.kind === 'textValue' || y.kind === 'textValue') {
    return x.kind === 'textValue' && y.kind === 'textValue' && x.value === y.value;
  }
  if (
    x.kind !== y.kind ||
    x.localName !== y.localName ||
    x.namespaceUri !== y.namespaceUri ||
    x.prefix !== y.prefix ||
    x.namespaceBindings.length !== y.namespaceBindings.length ||
    (x !== recordA && x.attributes.length !== y.attributes.length)
  )
    return false;
  for (let j = 0; j < x.namespaceBindings.length; j++) {
    const left = x.namespaceBindings[j]!,
      right = y.namespaceBindings[j]!;
    if (left.prefix !== right.prefix || left.namespaceUri !== right.namespaceUri) return false;
  }
  if (x !== recordA)
    for (let j = 0; j < x.attributes.length; j++) {
      const left = x.attributes[j]!,
        right = y.attributes[j]!;
      if (
        left.prefix !== right.prefix ||
        left.localName !== right.localName ||
        left.namespaceUri !== right.namespaceUri ||
        left.kind !== right.kind ||
        left.value !== right.value
      )
        return false;
    }
  return compareChildren(x, y, budget, depth + 1);
}
