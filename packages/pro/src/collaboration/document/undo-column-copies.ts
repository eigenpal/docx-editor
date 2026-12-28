/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * A suggested table column goes as one when its author undoes it.
 *
 * A suggested column marks each of its cells `w:cellIns` or `w:cellDel` (ECMA-376 Part 1
 * §17.13.5.2, §17.13.5.1). A row that anyone adds through the column later copies the marks, so
 * one decision reaches every row. The undo of the suggestion holds only the cells of its own
 * step. A copy left in the later row would stay pending on its own: accepting it would take one
 * cell, and what another participant typed there, out of that row. So the undo takes the
 * copies back too, also in a row that is deleted at that time and can come back.
 *
 * An undone row leaves no record of its cells. So the undo of a row notes the columns it
 * crosses, and the redo compares them with what the column is by then.
 *
 * The later row follows the column. When the inserted cells are gone, the copied cell goes.
 * When the cells stay without their marks, the copied cell stays and only its mark goes. The
 * same is true for cells that a decision took away, because the undo of it lists them again.
 */
import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import type { LogicalId } from './identity.ts';
import type { DocumentRegistry } from './registry.ts';
import {
  childArrayOf,
  isNodeMap,
  namespaceUriOf,
  NODE_CHILDREN_FIELD,
  readNodeShell,
} from './schema.ts';
import { signatureOf } from './undo-kept-properties.ts';
import { deleteSetRuns, fieldOf, liveEntry, structAt } from './yjs-items.ts';

const MARKS: readonly string[] = ['cellIns', 'cellDel'];

/** How many rows on each side of an added row tell what its columns are. */
const NEAR_ROWS = 8;

/** What an undo unlists with a suggested column, and where the redo lists it again. */
export interface ColumnCopy {
  readonly node: LogicalId;
  readonly from: LogicalId;
  readonly previous: LogicalId | undefined;
  readonly next: LogicalId | undefined;
}

/** A cell of a suggested column, and the mark that suggests it. */
interface MarkedCell {
  readonly cell: LogicalId;
  readonly mark: LogicalId;
}

/** A suggested column: the cells that tell what it is, and the copies that follow them. */
export interface SuggestedColumn {
  readonly own: readonly MarkedCell[];
  readonly copies: readonly MarkedCell[];
}

function childrenNamed(
  registry: DocumentRegistry,
  parent: LogicalId,
  ...names: readonly string[]
): LogicalId[] {
  const children = childArrayOf(registry.schema.nodes.get(parent))?.toArray() ?? [];
  return children.filter((id) => isNamed(registry, id, names) && registry.showsAsChild(id));
}

/** Reads the name alone: a scan of a large table asks this for each node of it. */
function isNamed(registry: DocumentRegistry, id: LogicalId, names: readonly string[]): boolean {
  const node = registry.schema.nodes.get(id);
  if (!isNodeMap(node)) return false;
  const { localName, namespaceId } = readNodeShell(node);
  return (
    names.includes(localName) &&
    namespaceUriOf(registry.schema.namespaces, namespaceId) === WML_NAMESPACE_URI
  );
}

const marksOfCell = (registry: DocumentRegistry, cell: LogicalId): LogicalId[] =>
  childrenNamed(registry, cell, 'tcPr').flatMap((properties) =>
    childrenNamed(registry, properties, ...MARKS)
  );

/** The table cell that `mark` is on, also a cell that no row lists, or null. */
function cellOfMark(registry: DocumentRegistry, mark: LogicalId): LogicalId | null {
  const properties = registry.parentOf(mark);
  const cell = properties && registry.parentOf(properties);
  return cell && isNamed(registry, cell, ['tc']) ? cell : null;
}

const isListed = (registry: DocumentRegistry, id: LogicalId): boolean =>
  registry.parentOf(id) !== null;

/** The nodes `step` listed in a parent, and that are still listed there. */
export function listedBy(registry: DocumentRegistry, step: unknown): Set<LogicalId> {
  const listed = new Set<LogicalId>();
  const insertions = (step as { readonly insertions?: unknown } | undefined)?.insertions;
  for (const run of deleteSetRuns(insertions)) {
    for (let clock = run.clock; clock < run.clock + run.length;) {
      const item = structAt(registry.doc, { client: run.client, clock });
      if (!item) break;
      const start = clock;
      clock = item.id.clock + item.length;
      const array = item.parent;
      if (!(array instanceof Y.Array) || fieldOf(array) !== NODE_CHILDREN_FIELD) continue;
      if (item.deleted && !item.redone) continue;
      for (let at = start; at < Math.min(clock, run.clock + run.length); at += 1) {
        const live = liveEntry(registry.doc, { client: run.client, clock: at });
        const id: unknown = live?.item.content.getContent()[live.offset];
        if (typeof id === 'string') listed.add(id as LogicalId);
      }
    }
  }
  return listed;
}

/** What an undo of one step does to suggested columns. */
export interface StepColumns {
  /** The columns the step suggested, with the copies that later rows hold. */
  readonly suggested: readonly SuggestedColumn[];
  /** The columns that cross the rows the step added, with the copies in those rows. */
  readonly crossed: readonly SuggestedColumn[];
}

/** Before an undo of `step`: the columns it suggested, and those that cross the rows it added. */
export function columnsOfStep(registry: DocumentRegistry, step: unknown): StepColumns {
  const listed = listedBy(registry, step);
  return {
    suggested: suggestedColumns(registry, listed),
    crossed: crossedColumns(registry, listed),
  };
}

function crossedColumns(
  registry: DocumentRegistry,
  listed: ReadonlySet<LogicalId>
): SuggestedColumn[] {
  const tables = new Set<LogicalId>();
  for (const id of listed) {
    const table = isNamed(registry, id, ['tr']) && registry.parentOf(id);
    if (table) tables.add(table);
  }
  return [...tables].flatMap((table) => {
    const rows = childrenNamed(registry, table, 'tr');
    const others = rows.filter((row) => !listed.has(row));
    const signed = new Map<LogicalId, SignedCell[]>();
    const marksIn = (row: LogicalId): readonly SignedCell[] => {
      const known = signed.get(row) ?? signedMarksOfRow(registry, row);
      signed.set(row, known);
      return known;
    };
    const crossed: SuggestedColumn[] = [];
    let at = 0;
    for (const row of rows) {
      if (!listed.has(row)) {
        at += 1;
        continue;
      }
      const near = others.slice(Math.max(0, at - NEAR_ROWS), at + NEAR_ROWS).flatMap(marksIn);
      for (const copy of near.length > 0 ? marksIn(row) : []) {
        const own = near.filter(({ signature }) => signature === copy.signature);
        if (own.length > 0) crossed.push({ own, copies: [copy] });
      }
    }
    return crossed;
  });
}

interface SignedCell extends MarkedCell {
  readonly signature: string | null;
}

const signedMarksOfRow = (registry: DocumentRegistry, row: LogicalId): SignedCell[] =>
  childrenNamed(registry, row, 'tc').flatMap((cell) =>
    marksOfCell(registry, cell).map((mark) => ({
      cell,
      mark,
      signature: signatureOf(registry, mark),
    }))
  );

function suggestedColumns(
  registry: DocumentRegistry,
  listed: ReadonlySet<LogicalId>
): SuggestedColumn[] {
  const columns = new Map<string, { table: LogicalId | null; own: MarkedCell[] }>();
  let addsCells: boolean | undefined;
  for (const id of listed) {
    // The step lists the new cell, new cell properties, or the mark alone.
    let marks: readonly LogicalId[] = [];
    if (isNamed(registry, id, ['tc'])) {
      const row = registry.parentOf(id);
      if (row && !listed.has(row)) marks = marksOfCell(registry, id);
    } else if (isNamed(registry, id, ['tcPr'])) {
      marks = childrenNamed(registry, id, ...MARKS);
    } else if (isNamed(registry, id, MARKS)) marks = [id];
    for (const mark of marks) {
      const cell = cellOfMark(registry, mark);
      const signature = signatureOf(registry, mark);
      if (!cell || !signature) continue;
      const row = registry.parentOf(cell);
      const table = row && registry.parentOf(row);
      // A step that adds a row copies the marks of its columns. They are not its own. A decision
      // took a cell out of its row: the step added a row when it lists other cells.
      if (row ? !table || listed.has(row) : (addsCells ??= listsCell(registry, listed))) continue;
      const column = columns.get(signature);
      if (!column) columns.set(signature, { table, own: [{ cell, mark }] });
      else {
        column.table ??= table;
        if (!column.own.some((known) => known.mark === mark)) column.own.push({ cell, mark });
      }
    }
  }
  if (columns.size === 0) return [];
  const later = laterCopies(registry, columns);
  return [...columns].flatMap(([signature, { own }]) => {
    const copies = later.get(signature) ?? [];
    // A column marks one cell of a row. More of them are the cells of a suggested row.
    const rows = [...own, ...copies].flatMap(({ cell }) => registry.parentOf(cell) ?? []);
    return copies.length > 0 && new Set(rows).size === rows.length ? [{ own, copies }] : [];
  });
}

const listsCell = (registry: DocumentRegistry, listed: ReadonlySet<LogicalId>): boolean =>
  [...listed].some((id) => isNamed(registry, id, ['tc']));

/** The copies of each column's mark, in its table and in rows and cells that nothing lists. */
function laterCopies(
  registry: DocumentRegistry,
  columns: ReadonlyMap<
    string,
    { readonly table: LogicalId | null; readonly own: readonly MarkedCell[] }
  >
): Map<string, MarkedCell[]> {
  const own = new Set([...columns.values()].flatMap((column) => column.own.map((o) => o.mark)));
  const later = new Map<string, MarkedCell[]>();
  // A deleted row or cell keeps its content but has no parent, so only the records lead to it.
  for (const key of registry.schema.nodes.keys()) {
    const mark = key as LogicalId;
    if (!isNamed(registry, mark, MARKS) || own.has(mark)) continue;
    const cell = cellOfMark(registry, mark);
    const signature = cell && signatureOf(registry, mark);
    const column = signature && columns.get(signature);
    if (!cell || !column) continue;
    const row = registry.parentOf(cell);
    const table = row && registry.parentOf(row);
    if (row && (!column.table || (table && table !== column.table))) continue;
    const copies = later.get(signature);
    if (copies) copies.push({ cell, mark });
    else later.set(signature, [{ cell, mark }]);
  }
  return later;
}

/** After the step: unlist the copies of each column that is gone. Returns those it unlisted. */
export function removeColumnCopies(
  registry: DocumentRegistry,
  columns: readonly SuggestedColumn[]
): ColumnCopy[] {
  const removed: ColumnCopy[] = [];
  for (const { own: known, copies } of columns) {
    // A deleted row keeps the marks it had. It tells what the column is only when no row is left.
    const inTable = known.filter(({ cell }) => {
      const row = registry.parentOf(cell);
      return !row || isListed(registry, row);
    });
    const own = inTable.length > 0 ? inTable : known;
    const shown = own.filter(({ cell }) => isListed(registry, cell) && registry.showsAsChild(cell));
    // The undo can take the mark alone, or cell properties that the suggestion added for it.
    const marked = ({ mark }: MarkedCell): boolean => cellOfMark(registry, mark) !== null;
    if (shown.some(marked)) continue;
    const unmarked = !own.some(marked);
    for (const { cell, mark } of copies) {
      let node = cell;
      if (!isListed(registry, cell)) {
        // A decision took the cells away. They return without marks if it is undone.
        if (!unmarked) continue;
        node = mark;
      } else if (shown.length > 0) {
        // An undo takes only the marks of inserted cells that another participant put back.
        node = mark;
      } else if (isNamed(registry, mark, ['cellDel'])) {
        // The deletion was accepted: the copy stays pending, so its own decision can follow.
        continue;
      }
      const from = registry.parentOf(node);
      const children = from && childArrayOf(registry.schema.nodes.get(from));
      const ids = children?.toArray() ?? [];
      const at = ids.indexOf(node);
      if (!from || !children || at < 0) continue;
      children.delete(at, 1);
      removed.push({ node, from, previous: ids[at - 1], next: ids[at + 1] });
    }
  }
  return removed;
}

/** On a redo of the undo that removed `copies`: each copy is listed where it was. */
export function restoreColumnCopies(
  registry: DocumentRegistry,
  copies: readonly ColumnCopy[]
): void {
  for (const { node, from, previous, next } of copies) {
    const children = childArrayOf(registry.schema.nodes.get(from));
    if (!children || registry.parentOf(node) !== null) continue;
    const ids = children.toArray();
    const before = next ? ids.indexOf(next) : -1;
    const after = previous ? ids.indexOf(previous) : -1;
    children.insert(before >= 0 ? before : after >= 0 ? after + 1 : ids.length, [node]);
  }
}
