/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two peers edit beside a vertical merge (w:vMerge, CT_VMerge, ECMA-376 Part 1 §17.4.84) whose
// cells repeat one bottom border (w:bottom, CT_Border, §17.4.3). The rows keep the same spacing
// for both peers and after save and reopen.

import { afterEach, expect, test } from 'bun:test';
import { createFixedMeasurer, layoutSemanticDocument } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage, type OoxmlPackage } from '@docx-editor.dev/core/store';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { collectKind, loadPackage, mainPart } from './document-support.ts';

const harness = createPeerHarness('merged-cell-repeated-border-layout');
afterEach(() => harness.cleanup());

const COLUMNS = 3;

/** Four rows of exact 11pt lines. The first column is merged over the first three rows. */
function documentBytes(): Uint8Array {
  const cell = (row: number, column: number) => {
    let properties = '';
    if (column === 0 && row < 3) {
      properties =
        `<w:vMerge${row === 0 ? ' w:val="restart"' : ''}/>` +
        '<w:tcBorders><w:bottom w:val="single" w:sz="12"/></w:tcBorders>';
    } else {
      const edges =
        (row === 1 || row === 2 ? '<w:top w:val="nil"/>' : '') +
        (row < 2 ? '<w:bottom w:val="nil"/>' : '');
      if (edges) properties = `<w:tcBorders>${edges}</w:tcBorders>`;
    }
    return `<w:tc><w:tcPr>${properties}</w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="220" w:lineRule="exact"/></w:pPr><w:r><w:t>r${row}c${column}</w:t></w:r></w:p></w:tc>`;
  };
  const rows = [0, 1, 2, 3].map(
    (row) => `<w:tr>${[0, 1, 2].map((column) => cell(row, column)).join('')}</w:tr>`
  );
  return zipDocument(
    '<w:tbl><w:tblPr><w:tblBorders><w:insideH w:val="single" w:sz="2"/></w:tblBorders>' +
      '<w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/></w:tblCellMar>' +
      `</w:tblPr><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(COLUMNS)}</w:tblGrid>` +
      `${rows.join('')}</w:tbl><w:p/><w:sectPr/>`
  );
}

function rowHeights(pkg: OoxmlPackage): number[] {
  const layout = layoutSemanticDocument(mainPart(pkg), 0, {
    measurer: createFixedMeasurer(5, 12),
  });
  const table = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'table')!;
  return table.rows.map((row) => Number(row.box.height.toFixed(6)));
}

/** Both peers and the saved copy converge on these row heights. */
function expectHeights(alice: Peer, bob: Peer, heights: readonly number[]): void {
  harness.expectConverged(alice, bob);
  const saved = loadPackage(writeOoxmlPackage(harness.packageOf(alice)));
  for (const pkg of [harness.packageOf(alice), harness.packageOf(bob), saved])
    expect(rowHeights(pkg)).toEqual([...heights]);
}

function tableIds(peer: Peer) {
  const pkg = harness.packageOf(peer);
  return {
    table: collectKind(pkg, 'table')[0]!.id,
    rows: collectKind(pkg, 'tableRow').map((row) => row.id),
    cells: collectKind(pkg, 'tableCell').map((cell) => cell.id),
  };
}

function cellTexts(peer: Peer): string[] {
  return collectKind(harness.packageOf(peer), 'tableCell').map(nodeText);
}

test('peers keep repeated merged border spacing while one changes a neighboring border', async () => {
  const { alice, bob, pause, resume } = await harness.pair(documentBytes());
  expectHeights(alice, bob, [11, 12.5, 12.5, 12.5]);

  pause();
  const ids = tableIds(alice);
  harness.apply(alice, [
    {
      op: 'setTableCellBorders',
      tableId: ids.table,
      cellIds: [ids.cells[COLUMNS + 1]!],
      scope: 'top',
      spec: { style: 'single', size: 24, color: { kind: 'hex', value: '000000' } },
    },
  ]);
  harness.apply(bob, [
    {
      op: 'insertText',
      paragraphId: harness.paragraphIdAt(bob, 2 * COLUMNS + 1),
      offset: 4,
      text: 'B',
    },
  ]);
  resume();
  expectHeights(alice, bob, [11, 14, 12.5, 12.5]);
  expect(cellTexts(alice)[2 * COLUMNS + 1]).toBe('r2c1B');

  const bobIds = tableIds(bob);
  harness.apply(bob, [
    {
      op: 'setTableCellBorders',
      tableId: bobIds.table,
      cellIds: [bobIds.cells[COLUMNS + 1]!],
      scope: 'none',
      target: 'top',
    },
  ]);
  expectHeights(alice, bob, [11, 12.5, 12.5, 12.5]);
});

test('peers keep repeated merged border spacing when one deletes a middle row', async () => {
  const { alice, bob, pause, resume } = await harness.pair(documentBytes());

  pause();
  const ids = tableIds(alice);
  harness.apply(alice, [{ op: 'deleteTableRow', tableId: ids.table, rowId: ids.rows[1]! }]);
  harness.apply(bob, [
    {
      op: 'insertText',
      paragraphId: harness.paragraphIdAt(bob, 2 * COLUMNS + 1),
      offset: 4,
      text: 'B',
    },
  ]);
  resume();
  expectHeights(alice, bob, [11, 12.5, 12.5]);
  expect(cellTexts(bob)[COLUMNS + 1]).toBe('r2c1B');
});
