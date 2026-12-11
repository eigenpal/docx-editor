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
 * The markup of `run` that its format does not hold, such as `w:lang`, theme attributes, or a
 * font hint. A property element or attribute is hidden when the run without it still has the
 * same format. Null when the run has no format.
 */
function hiddenMarkupOf(run: OoxmlGenericElementNode): string | null {
  const format = equationRunFormat(run);
  if (!format) return null;
  const key = formatKey(format);
  const sameWithout = (container: OoxmlNode, replacement: OoxmlNode | null): boolean => {
    const children = run.children.flatMap((child) =>
      child !== container ? [child] : replacement ? [replacement] : []
    );
    const changed = equationRunFormat({ ...run, children } as OoxmlGenericElementNode);
    return changed !== null && formatKey(changed) === key;
  };
  const hidden: string[] = [];
  for (const container of run.children) {
    if (container.kind === 'textValue' || isMath(container, 't')) continue;
    for (const property of container.children) {
      const without = { ...container, children: container.children.filter((c) => c !== property) };
      if (sameWithout(container, without as OoxmlNode)) {
        hidden.push(markupOf(property));
        continue;
      }
      if (property.kind === 'textValue') continue;
      for (const attribute of property.attributes) {
        const stripped = {
          ...property,
          attributes: property.attributes.filter((a) => a !== attribute),
        };
        const children = container.children.map((c) => (c === property ? stripped : c));
        if (sameWithout(container, { ...container, children } as OoxmlNode)) {
          hidden.push(`${property.localName}@${attribute.localName}=${attribute.value}`);
        }
      }
    }
  }
  return hidden.sort().join('|');
}

/**
 * The property children of each formatted run (`m:r`, 22.1.2.87) of `equation`, by the format
 * they mean. A copy must never move markup that the format does not hold, such as `w:lang`,
 * to another run. So the map is empty when the formatted runs differ in that markup; equal
 * formats then also have equal markup. The walk stops at the node limit.
 */
export function formattedRunsOf(
  equation: OoxmlNode,
  limits: ResolvedOmmlLimits
): ReadonlyMap<string, readonly OoxmlNode[]> {
  const runs = new Map<string, readonly OoxmlNode[]>();
  let hidden: string | undefined;
  let mixed = false;
  let visited = 0;
  const visit = (node: OoxmlNode): void => {
    if (mixed || node.kind === 'textValue') return;
    // Past the node limit, unvisited runs cannot be compared, so no copy is offered.
    if (++visited > limits.maxNodes) {
      mixed = true;
      return;
    }
    if (isMath(node, 'r')) {
      const format = equationRunFormat(node);
      const markup = hiddenMarkupOf(node);
      if (!format || markup === null) return;
      if (hidden !== undefined && hidden !== markup) mixed = true;
      hidden = markup;
      const key = formatKey(format);
      if (!runs.has(key))
        runs.set(
          key,
          node.children.filter((child) => !isMath(child, 't'))
        );
      return;
    }
    for (const child of node.children) visit(child);
  };
  visit(equation);
  return mixed ? new Map() : runs;
}

/** The `format` of each text in a checked expression, which is bounded plain data. */
export function textFormats(expression: unknown, found: object[] = []): object[] {
  if (Array.isArray(expression)) {
    for (const item of expression) textFormats(item, found);
  } else if (expression !== null && typeof expression === 'object') {
    const record = expression as { kind?: unknown; format?: unknown };
    if (record.kind === 'text' && record.format !== null && typeof record.format === 'object') {
      found.push(record.format);
    }
    for (const [key, value] of Object.entries(expression)) {
      if (key !== 'format') textFormats(value, found);
    }
  }
  return found;
}
