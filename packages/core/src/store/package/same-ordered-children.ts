import { MAX_XML_DEPTH } from './xml-reader.ts';
import type { OoxmlElement } from './ooxml-tree.ts';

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
  return compareChildren(a, b, { remaining: 4096 }, 0, recordA, recordB);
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
    if ((x === recordA) !== (y === recordB)) return false;
    if (x === y) continue;
    if (x.kind === 'textValue' || y.kind === 'textValue') {
      if (x.kind !== 'textValue' || y.kind !== 'textValue' || x.value !== y.value) return false;
      continue;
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
    if (!compareChildren(x, y, budget, depth + 1)) return false;
  }
  return true;
}
