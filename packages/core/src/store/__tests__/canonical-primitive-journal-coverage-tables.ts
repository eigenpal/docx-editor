// Journal coverage fixtures for the table structure ops: a paragraph joined into a table,
// row and column moves, and a cell shift (`w:tbl`, CT_Tbl; `w:tr`, CT_Row; `w:tc`, CT_Tc).

import type { TreeDocOp } from '../store/tree-ops.ts';
import type { TreePackageStore } from '../store/tree-package-store.ts';
import {
  paragraphIds,
  plainDoc,
  tableIds,
  transactBody,
  zipDoc,
  type JournalCoverageFixture,
} from './canonical-primitive-journal-coverage-support.ts';

function story(
  kind: JournalCoverageFixture['kind'],
  bytes: Uint8Array,
  op: (store: TreePackageStore) => TreeDocOp
): JournalCoverageFixture {
  return { kind, bytes, apply: (store) => transactBody(store, op(store)) };
}

/** The fixtures; `table` is a two-by-two table body with a closing paragraph. */
export function tableStructureCoverageFixtures(table: string): JournalCoverageFixture[] {
  return [
    story(
      'joinIntoTable',
      // A section-marked paragraph between two tables of different grids and properties: the
      // break goes, and the merge builds one grid, cell spans, row grid columns, and row exceptions.
      plainDoc(
        '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>' +
          '<w:p><w:r><w:t>Top</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
          '<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>Hello</w:t></w:r></w:p>' +
          '<w:tbl><w:tblPr><w:jc w:val="center"/></w:tblPr><w:tblGrid><w:gridCol w:w="1500"/>' +
          '<w:gridCol w:w="1500"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc>' +
          '<w:tc><w:p/></w:tc></w:tr></w:tbl><w:p/><w:sectPr/>'
      ),
      (store) => ({ op: 'joinIntoTable', paragraphId: paragraphIds(store)[1]! })
    ),
    story('moveTableRows', zipDoc({ body: table }), (store) => {
      const ids = tableIds(store);
      return {
        op: 'moveTableRows',
        tableId: ids.tableId,
        rowIds: [ids.rowIds[1]!],
        beforeRowId: ids.rowIds[0]!,
      };
    }),
    // Past the last paragraph: a new table, a cross-parent row move, a closing paragraph.
    story('moveTableRowsOut', zipDoc({ body: table }), (store) => {
      const ids = tableIds(store);
      return {
        op: 'moveTableRowsOut',
        tableId: ids.tableId,
        rowIds: [ids.rowIds[1]!],
        direction: 'down',
      };
    }),
    story('moveTableColumns', zipDoc({ body: table }), (store) => {
      const ids = tableIds(store);
      return {
        op: 'moveTableColumns',
        tableId: ids.tableId,
        gridColumnIds: [ids.gridColIds[1]!],
        beforeGridColumnId: ids.gridColIds[0]!,
      };
    }),
    story('shiftTableCells', zipDoc({ body: table }), (store) => {
      const ids = tableIds(store);
      return {
        op: 'shiftTableCells',
        tableId: ids.tableId,
        cellIds: [ids.cellIds[0]!],
        direction: 'left',
      };
    }),
  ];
}
