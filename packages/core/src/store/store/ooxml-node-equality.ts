import type { OoxmlPackage } from '../package/ooxml-package.ts';
import type { OoxmlNode, OoxmlElement } from '../package/ooxml-tree.ts';

/** OOXML equality that ignores canonical node ids, which are intentionally fresh after copies. */
export function equivalentNodes(left: readonly OoxmlNode[], right: readonly OoxmlNode[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((node, index) => equivalentNode(node, right[index]!));
}

function equivalentNode(left: OoxmlNode, right: OoxmlNode): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'textValue' || right.kind === 'textValue') {
    return left.kind === 'textValue' && right.kind === 'textValue' && left.value === right.value;
  }
  return (
    equivalentElementNamesAndAttributes(left, right) &&
    equivalentNodes(left.children, right.children)
  );
}

export function equivalentElementNamesAndAttributes(
  left: OoxmlElement,
  right: OoxmlElement
): boolean {
  if (
    left.namespaceUri !== right.namespaceUri ||
    left.localName !== right.localName ||
    left.attributes.length !== right.attributes.length
  ) {
    return false;
  }
  for (let index = 0; index < left.attributes.length; index += 1) {
    const a = left.attributes[index]!;
    const b = right.attributes[index]!;
    if (
      a.namespaceUri !== b.namespaceUri ||
      a.localName !== b.localName ||
      a.prefix !== b.prefix ||
      a.value !== b.value
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Whether `after` is the package `before` was: the same parts, each the same tree node for
 * node, ids included, and every other package field the same object.
 *
 * A transaction whose ops rebuild a part into the tree it already held — a format write of the
 * properties a run already carries — changed nothing. Structural sharing keeps each untouched
 * subtree object-identical, so this walks only the rebuilt spine.
 */
export function unchangedPackage(before: OoxmlPackage, after: OoxmlPackage): boolean {
  if (before === after) return true;
  const keys = Object.keys(after) as (keyof OoxmlPackage)[];
  if (keys.length !== Object.keys(before).length) return false;
  if (keys.some((key) => key !== 'parts' && after[key] !== before[key])) return false;
  if (after.parts.size !== before.parts.size) return false;
  for (const [name, part] of after.parts) {
    const previous = before.parts.get(name);
    if (previous !== part && (previous === undefined || !sameValue(previous, part))) return false;
  }
  return true;
}

/** Deep equality over plain objects and arrays. Any other object must be the same object. */
function sameValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== 'object' || typeof right !== 'object' || !left || !right) return false;
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false;
    return left.every((item, index) => sameValue(item, right[index]));
  }
  const prototype: unknown = Object.getPrototypeOf(left);
  if (prototype !== Object.getPrototypeOf(right)) return false;
  if (prototype !== Object.prototype && prototype !== null) return false;
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const keys = Object.keys(leftRecord);
  if (keys.length !== Object.keys(rightRecord).length) return false;
  return keys.every(
    (key) => Object.hasOwn(rightRecord, key) && sameValue(leftRecord[key], rightRecord[key])
  );
}
