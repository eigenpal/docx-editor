// Cell formatting as a suggestion: `w:tcPr/w:tcPrChange` (`CT_TcPrChange`, ECMA-376 Part 1
// §17.13.5.36) keeps the cell properties that a fill, border or vertical alignment write replaced.
//
// A ROW IS RECORDED WHOLE. A row's cell history is one decision, and rejecting it gives a cell
// that has no record default formatting (`restoreUnrecordedCells`): its width and its own fill
// would go. So a write that records one cell also records the cells beside it, unchanged, and
// those records go again once no record in the row says anything. A cell inside a content control
// (`CT_SdtCell`, §17.5.2.32) is a cell of the row like any other.
//
// EACH ROW IS A REVISION OF ITS OWN. Review joins the revisions of adjacent rows into one entry,
// and a later change to a row can end that entry there (`groupTableFormatting`). A revision that
// spans rows would then be decided for one part of a row, and the rest of the row would reset.

import type { EditOptions } from '../package/ooxml-edit.ts';
import type { OoxmlElement, OoxmlPart, OoxmlTableCellNode } from '../package/ooxml-tree.ts';
import type { WmlFreshNamespaceContext } from '../package/wml-namespace.ts';
import { tableChildren } from './revision-table-children.ts';
import { nextRevisionId } from './tree-op-revision-ids.ts';
import { cellWithRecordedProperties } from './tree-op-table-recorded-properties.ts';
import { isWmlElement, wmlChildNamed } from './tree-op-table-shared.ts';
import type { EditableTableTopology } from './tree-op-table-topology.ts';
import { build } from './tree-op-tracked.ts';
import {
  insideOwnInsertion,
  ownedBy,
  propertyRecordDiffers,
  withPropertyChangeRecord,
} from './tree-op-tracked-properties.ts';
import type { RevisionAttributionInput } from './tree-op-types.ts';

/**
 * The cells to write for `written`, with the records that `revision` proposes, by cell id. A
 * direct write proposes none, and keeps the records that the cells hold in step.
 */
export function cellsWithFormatRecords(
  part: OoxmlPart,
  { table, rows }: EditableTableTopology,
  written: ReadonlyMap<string, OoxmlTableCellNode>,
  revision: RevisionAttributionInput | undefined,
  mint: () => string,
  wml: WmlFreshNamespaceContext,
  options?: EditOptions
): ReadonlyMap<string, OoxmlTableCellNode> {
  if (!revision) {
    const direct = rows.flatMap(({ cells }) => cells.filter((cell) => written.has(cell.id)));
    return new Map([
      ...written,
      ...direct.map(
        (cell) => [cell.id, cellWithRecordedProperties(cell, written.get(cell.id)!, mint)] as const
      ),
    ]);
  }
  const { author } = revision;
  let ownMint: (() => string) | undefined;
  const mintRevisionId = (): string =>
    options?.trackedRevisionIds?.mint() ?? (ownMint ??= nextRevisionId(part))();
  let rowRevisionId: string | undefined;
  const record = (prior: OoxmlTableCellNode, next: OoxmlTableCellNode, unchangedToo: boolean) =>
    withCellProperties(
      next,
      withPropertyChangeRecord({
        container: 'cellProperties',
        prior: cellProperties(prior),
        next: cellProperties(next),
        revision,
        mint,
        nextRevisionId: () => (rowRevisionId ??= mintRevisionId()),
        wml,
        unchangedToo,
      }),
      mint,
      wml
    );
  const tableHistory = holdsHistory(table, ['tblPr', 'tblGrid']);
  const result = new Map(written);
  for (const { row, cells: direct } of rows) {
    if (!direct.some((cell) => written.has(cell.id))) continue;
    const cells = tableChildren(row, 'tableCell') as OoxmlTableCellNode[];
    // Rejecting the author's own new row or table removes its formatting too.
    if (insideOwnInsertion(part, cells[0]!.id, author)) continue;
    rowRevisionId = undefined;
    const after = cells.map((cell) => {
      const next = written.get(cell.id);
      if (!next) return cell;
      // Formatting in the author's own new column is part of that insertion.
      return insertedBy(cell, author)
        ? cellWithRecordedProperties(cell, next, mint, true)
        : record(cell, next, false);
    });
    const history = tableHistory || holdsHistory(row, ['trPr', 'tblPrEx']);
    const decides = after.some((cell) => {
      const own = recordOf(cell);
      if (!own) return false;
      return (
        history ||
        !ownedBy(own, author) ||
        propertyRecordDiffers('cellProperties', cellProperties(cell))
      );
    });
    after.forEach((cell, index) => {
      const existing = recordOf(cell);
      const settled =
        decides === (existing !== undefined)
          ? cell
          : decides
            ? record(cells[index]!, cell, true)
            : withCellProperties(
                cell,
                cellProperties(cell).filter((child) => child !== existing),
                mint,
                wml
              );
      if (settled !== cells[index]) result.set(settled.id, settled);
    });
  }
  return result;
}

function cellProperties(cell: OoxmlTableCellNode): OoxmlElement['children'] {
  return wmlChildNamed(cell, 'tcPr')?.children ?? [];
}

function recordOf(cell: OoxmlTableCellNode): OoxmlElement['children'][number] | undefined {
  return cellProperties(cell).find((child) => isWmlElement(child, 'tcPrChange'));
}

/** Whether `author` proposed the column this cell came with (`w:cellIns`, §17.13.5.2). */
function insertedBy(cell: OoxmlTableCellNode, author: string): boolean {
  return cellProperties(cell).some(
    (child) => isWmlElement(child, 'cellIns') && ownedBy(child, author)
  );
}

/** Whether one of these property containers of a table or row holds a property change record. */
function holdsHistory(owner: OoxmlElement, containers: readonly string[]): boolean {
  return containers.some((name) =>
    wmlChildNamed(owner, name)?.children.some((child) => isWmlElement(child, `${name}Change`))
  );
}

/** `cell` with these cell properties. The record needs a `w:tcPr`, so a cell without one gets it. */
function withCellProperties(
  cell: OoxmlTableCellNode,
  properties: OoxmlElement['children'],
  mint: () => string,
  wml: WmlFreshNamespaceContext
): OoxmlTableCellNode {
  const existing = wmlChildNamed(cell, 'tcPr');
  if (existing) {
    const tcPr = Object.freeze({ ...existing, children: properties }) as OoxmlElement;
    const children = cell.children.map((child) => (child === existing ? tcPr : child));
    return Object.freeze({ ...cell, children }) as OoxmlTableCellNode;
  }
  const { prefix: _, ...tcPr } = build(mint(), 'generic', 'tcPr', [], properties);
  const spelled = {
    ...tcPr,
    ...(wml.elementPrefix === undefined ? {} : { prefix: wml.elementPrefix }),
  } as OoxmlElement;
  return Object.freeze({ ...cell, children: [spelled, ...cell.children] }) as OoxmlTableCellNode;
}
