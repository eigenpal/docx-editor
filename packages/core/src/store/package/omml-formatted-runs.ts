// Run properties that an expression write copies from the equation that it replaces.
//
// A text expression with a `format` is written as a run (`m:r`, ECMA-376 Part 1, 22.1.2.87)
// that carries a copy of the properties of a source run with the same format. The read-back
// check of the write then confirms that the copy means that format.

import { equationRunFormat } from './omml-run-format.ts';
import type { ResolvedOmmlLimits } from './omml-equation.ts';
import type { OoxmlGenericElementNode, OoxmlNode } from './ooxml-tree.ts';

const MATH = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

const isMath = (node: OoxmlNode, localName: string): node is OoxmlGenericElementNode =>
  node.kind === 'generic' && node.namespaceUri === MATH && node.localName === localName;

/** A key for an expression `format` that does not depend on the order of its fields. */
export function formatKey(format: unknown): string {
  const sorted = (value: unknown): unknown =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(
          Object.keys(value)
            .sort()
            .map((key) => [key, sorted((value as Record<string, unknown>)[key])])
        )
      : value;
  return JSON.stringify(sorted(format));
}

/** The markup of `node` without its ids, to compare property subtrees. */
function markupOf(node: OoxmlNode): string {
  return JSON.stringify(node, (key, value: unknown) => (key === 'id' ? undefined : value));
}

/**
 * The property children of each formatted run (`m:r`, 22.1.2.87) of `equation`, by the format
 * they mean. A format whose runs differ in markup that the format does not hold, such as
 * `w:lang`, has no entry, so a write never moves that markup to another run. The walk stops
 * at the node limit.
 */
export function formattedRunsOf(
  equation: OoxmlNode,
  limits: ResolvedOmmlLimits
): ReadonlyMap<string, readonly OoxmlNode[]> {
  const found = new Map<string, { children: readonly OoxmlNode[]; markup: string } | null>();
  let visited = 0;
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue' || ++visited > limits.maxNodes) return;
    if (isMath(node, 'r')) {
      const format = equationRunFormat(node);
      if (!format) return;
      const key = formatKey(format);
      const children = node.children.filter((child) => !isMath(child, 't'));
      const markup = children.map(markupOf).join('');
      const known = found.get(key);
      if (known === undefined) found.set(key, { children, markup });
      else if (known !== null && known.markup !== markup) found.set(key, null);
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(equation);
  const runs = new Map<string, readonly OoxmlNode[]>();
  for (const [key, entry] of found) if (entry) runs.set(key, entry.children);
  return runs;
}
