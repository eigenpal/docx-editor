// The cell properties inside a pending cell formatting record.
//
// `w:tcPrChange` (`CT_TcPrChange`, ECMA-376 Part 1 §17.13.5.36) keeps a copy of all the cell's
// properties. A suggested fill also copies the width, and it records the unchanged cells beside
// it. Where the copy and the cell hold one value of a property, the suggestion says nothing about
// that property. An edit that writes the property directly then writes the copy too, so a later
// rejection takes back the suggestion and not the direct edit, or a width that the grid no longer
// has. A copy with another value is a suggestion about the property, and stays.

import type { OoxmlElement, OoxmlTableCellNode } from '../package/ooxml-tree.ts';
import { equivalentNodes } from './ooxml-node-equality.ts';
import { cloneWithNewIds } from './tree-op-nodes.ts';
import { patchTcPrChild, removeTcPrChild } from './tree-op-table-properties.ts';
import { isWmlElement, wmlChildNamed } from './tree-op-table-shared.ts';

/** The width, the span and the vertical merge (§17.4.71, §17.4.17, §17.4.84). */
const SHAPE_PROPERTIES = ['tcW', 'gridSpan', 'vMerge'] as const;
/** The members of `CT_TcPr` (§17.4.69) that are revisions, which a record never copies. */
const REVISIONS: ReadonlySet<string> = new Set(['cellIns', 'cellDel', 'cellMerge', 'tcPrChange']);

function sameProperty(left: OoxmlElement, right: OoxmlElement, name: string): boolean {
  const [a, b] = [wmlChildNamed(left, name), wmlChildNamed(right, name)];
  return a === b || (a !== undefined && b !== undefined && equivalentNodes([a], [b]));
}

/** Whether `record`, a `w:tcPrChange` of the `w:tcPr` `cell`, names the shape the cell has. */
export function recordsCellShape(cell: OoxmlElement, record: OoxmlElement): boolean {
  const copy = wmlChildNamed(record, 'tcPr');
  return copy !== undefined && SHAPE_PROPERTIES.every((name) => sameProperty(cell, copy, name));
}

/** The properties whose value differs between these cell properties. */
function changedProperties(prior: OoxmlElement, next: OoxmlElement): string[] {
  const names = new Set<string>();
  for (const child of [...prior.children, ...next.children]) {
    if (child.kind === 'textValue' || REVISIONS.has(child.localName)) continue;
    if (isWmlElement(child, child.localName)) names.add(child.localName);
  }
  return [...names].filter((name) => !sameProperty(prior, next, name));
}

/** `target` with the values that `source` has for these properties. */
function withPropertiesOf(
  target: OoxmlElement,
  source: OoxmlElement,
  names: readonly string[],
  nextId: () => string
): OoxmlElement {
  let written = target;
  for (const name of names) {
    const property = wmlChildNamed(source, name);
    const replaced = wmlChildNamed(target, name);
    // The property keeps its node, so concurrent edits of one width leave one width.
    const patched = property
      ? patchTcPrChild(written, {
          ...(cloneWithNewIds(property, nextId) as OoxmlElement),
          ...(replaced && { id: replaced.id }),
        } as OoxmlElement)
      : removeTcPrChild(written, name);
    if (patched.ok) written = patched.container;
  }
  return written;
}

/** `record`, a `w:tcPrChange`, with `written` as its copy of the cell properties. */
function recordWith(record: OoxmlElement, copy: OoxmlElement, written: OoxmlElement): OoxmlElement {
  return Object.freeze({
    ...record,
    children: record.children.map((child) => (child === copy ? written : child)),
  }) as OoxmlElement;
}

/**
 * The cell properties `next`, written directly over `prior`. Their record gets each change to a
 * property on which it agreed with `prior`, or `every` change.
 */
export function withRecordedProperties(
  prior: OoxmlElement,
  next: OoxmlElement,
  nextId: () => string,
  every = false
): OoxmlElement {
  const record = wmlChildNamed(next, 'tcPrChange');
  const copy = record && wmlChildNamed(record, 'tcPr');
  if (!copy) return next;
  const follows = changedProperties(prior, next).filter(
    (name) => every || sameProperty(prior, copy, name)
  );
  const written = withPropertiesOf(copy, next, follows, nextId);
  if (written === copy) return next;
  const children = next.children.map((child) =>
    child === record ? recordWith(record, copy, written) : child
  );
  return Object.freeze({ ...next, children }) as OoxmlElement;
}

/** The cell `next`, written directly over `prior`, with `withRecordedProperties`. */
export function cellWithRecordedProperties(
  prior: OoxmlTableCellNode,
  next: OoxmlTableCellNode,
  nextId: () => string,
  every = false
): OoxmlTableCellNode {
  const before = wmlChildNamed(prior, 'tcPr');
  const after = wmlChildNamed(next, 'tcPr');
  const tcPr = before && after && withRecordedProperties(before, after, nextId, every);
  if (!tcPr || tcPr === after) return next;
  const children = next.children.map((child) => (child === after ? tcPr : child));
  return Object.freeze({ ...next, children }) as OoxmlTableCellNode;
}

/**
 * `cell`, new in the row of `source`, with the record of `source` around its own properties. The
 * rejection of a row's record resets each cell without one (`restoreUnrecordedCells`), and a new
 * cell is no part of that suggestion. Formatting that the cell took over from `source` is.
 */
export function cellJoiningRecord(
  cell: OoxmlTableCellNode,
  source: OoxmlTableCellNode,
  nextId: () => string
): OoxmlTableCellNode {
  const suggested = wmlChildNamed(source, 'tcPr');
  const record = suggested && wmlChildNamed(suggested, 'tcPrChange');
  const copy = record && wmlChildNamed(record, 'tcPr');
  if (!copy) return cell;
  const existing = wmlChildNamed(cell, 'tcPr');
  if (existing && wmlChildNamed(existing, 'tcPrChange')) return cell;
  const own = existing ?? ({ ...suggested, id: nextId(), children: [] } as OoxmlElement);
  const former = {
    ...copy,
    children: own.children.filter(
      (child) => child.kind === 'textValue' || !REVISIONS.has(child.localName)
    ),
  } as OoxmlElement;
  const taken = changedProperties(copy, suggested).filter((name) =>
    sameProperty(own, suggested, name)
  );
  const joined = recordWith(record, copy, withPropertiesOf(former, copy, taken, nextId));
  const tcPr = Object.freeze({
    ...own,
    children: [...own.children, cloneWithNewIds(joined, nextId)],
  }) as OoxmlElement;
  const children = [tcPr, ...cell.children.filter((child) => child !== existing)];
  return Object.freeze({ ...cell, children }) as OoxmlTableCellNode;
}
