/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// moveTableRows and moveTableColumns between two peers: every peer shows the same row and
// column order, a peer's typing in a moved row survives, concurrent moves keep every row
// once, and an undo takes back only the mover's own move.

import { afterEach, describe, expect, test } from 'bun:test';
import type { OoxmlNode, TreeDocOp } from '@docx-editor.dev/core/store';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const harness = createPeerHarness('move-table-rows-room');
afterEach(() => harness.cleanup());

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string) => `<w:tc>${p(text)}</w:tc>`;
const tr = (label: string) => `<w:tr>${tc(`${label}1`)}${tc(`${label}2`)}</w:tr>`;
const TABLE =
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `${['A', 'B', 'C', 'D'].map(tr).join('')}</w:tbl>`;
const DOC = zipDocument(p('before') + TABLE + p('after') + '<w:sectPr/>');

type Element = Exclude<OoxmlNode, { kind: 'textValue' }>;

function elements(peer: Peer, localName: string): Element[] {
  const found: Element[] = [];
  walk(harness.packageOf(peer).parts.get('/word/document.xml')!.root, (node) => {
    if (node.kind !== 'textValue' && node.localName === localName) found.push(node);
  });
  return found;
}

const tableId = (peer: Peer) => elements(peer, 'tbl')[0]!.id;

/** Each row's cell texts joined, in table order: `A1|A2`. */
function rows(peer: Peer): string[] {
  return elements(peer, 'tr').map((row) =>
    row.children
      .filter((child) => child.kind !== 'textValue' && child.localName === 'tc')
      .map(nodeText)
      .join('|')
  );
}

/** The row whose first cell starts with `label`. */
function rowId(peer: Peer, label: string): string {
  const found = elements(peer, 'tr').find((row) => nodeText(row).startsWith(`${label}1`));
  if (!found) throw new Error(`no row ${label}`);
  return found.id;
}

const moveRows = (peer: Peer, labels: string[], before: string | null): TreeDocOp => ({
  op: 'moveTableRows',
  tableId: tableId(peer),
  rowIds: labels.map((label) => rowId(peer, label)),
  beforeRowId: before === null ? null : rowId(peer, before),
});

/** The paragraph in the cell that reads `text`. */
function paragraphId(peer: Peer, text: string): string {
  const found = elements(peer, 'p').find((node) => nodeText(node) === text);
  if (!found) throw new Error(`no paragraph ${text}`);
  return found.id;
}

const ORIGINAL = ['A1|A2', 'B1|B2', 'C1|C2', 'D1|D2'];

describe('moving table rows between peers', () => {
  test('a move shows the same row order on every peer and a late joiner', async () => {
    const { alice, bob } = await harness.pair(DOC);
    harness.apply(alice, [moveRows(alice, ['C', 'D'], 'A')]);
    const expected = ['C1|C2', 'D1|D2', 'A1|A2', 'B1|B2'];
    expect(rows(alice)).toEqual(expected);
    expect(rows(bob)).toEqual(expected);
    const late = await harness.join(alice, 'late');
    expect(rows(late)).toEqual(expected);
    harness.expectConverged(alice, bob);
  });

  test('a move to the end of the table converges', async () => {
    const { alice, bob } = await harness.pair(DOC);
    harness.apply(alice, [moveRows(alice, ['A'], null)]);
    expect(rows(bob)).toEqual(['B1|B2', 'C1|C2', 'D1|D2', 'A1|A2']);
    harness.expectConverged(alice, bob);
  });

  test('typing in a row the other peer moves at the same time survives', async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOC);
    pause();
    harness.apply(alice, [moveRows(alice, ['C'], 'A')]);
    harness.apply(bob, [
      { op: 'insertText', paragraphId: paragraphId(bob, 'C2'), offset: 2, text: 'x' },
    ]);
    resume();
    harness.expectConverged(alice, bob);
    expect(rows(alice)).toEqual(['C1|C2x', 'A1|A2', 'B1|B2', 'D1|D2']);
  });

  test('concurrent moves of different rows keep every row once', async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOC);
    pause();
    harness.apply(alice, [moveRows(alice, ['D'], 'A')]);
    harness.apply(bob, [moveRows(bob, ['A'], null)]);
    resume();
    harness.expectConverged(alice, bob);
    expect([...rows(alice)].sort()).toEqual(ORIGINAL);
    expect(rows(bob)).toEqual(rows(alice));
  });

  test('concurrent moves of the same row converge on one copy of it', async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOC);
    pause();
    harness.apply(alice, [moveRows(alice, ['B'], 'A')]);
    harness.apply(bob, [moveRows(bob, ['B'], null)]);
    resume();
    harness.expectConverged(alice, bob);
    expect([...rows(alice)].sort()).toEqual(ORIGINAL);
  });

  test('a move while the other peer deletes the row converges on the deletion', async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOC);
    pause();
    harness.apply(alice, [moveRows(alice, ['C'], 'A')]);
    harness.apply(bob, [{ op: 'deleteTableRow', tableId: tableId(bob), rowId: rowId(bob, 'C') }]);
    resume();
    harness.expectConverged(alice, bob);
    expect(rows(alice)).toEqual(['A1|A2', 'B1|B2', 'D1|D2']);
  });

  test('an undo takes back the move and keeps the other peer typing', async () => {
    const { alice, bob } = await harness.pair(DOC);
    harness.apply(alice, [moveRows(alice, ['D'], 'B')]);
    harness.apply(bob, [
      { op: 'insertText', paragraphId: paragraphId(bob, 'D1'), offset: 2, text: 'y' },
    ]);
    expect(alice.room.session.undo()).toBe(true);
    harness.expectConverged(alice, bob);
    expect(rows(bob)).toEqual(['A1|A2', 'B1|B2', 'C1|C2', 'D1y|D2']);
    expect(alice.room.session.redo()).toBe(true);
    harness.expectConverged(alice, bob);
    expect(rows(bob)).toEqual(['A1|A2', 'D1y|D2', 'B1|B2', 'C1|C2']);
  });

  test('a suggested move shows the moved-paragraph form on every peer, and a late joiner too', async () => {
    const { alice, bob } = await harness.pair(DOC);
    harness.apply(alice, [
      { ...moveRows(alice, ['C'], 'A'), revision: { author: 'Alice' } } as TreeDocOp,
    ]);
    harness.expectConverged(alice, bob);
    expect(rows(bob)).toEqual(['C1|C2', 'A1|A2', 'B1|B2', 'C1|C2', 'D1|D2']);
    // `w:pPr/w:rPr/w:moveTo|w:moveFrom` (17.13.5.26, 17.13.5.21), no row markers.
    const marks = (peer: Peer, name: string) =>
      elements(peer, 'rPr').filter((rPr) =>
        rPr.children.some((child) => child.kind !== 'textValue' && child.localName === name)
      ).length;
    const names = (peer: Peer) =>
      [...elements(peer, 'moveToRangeStart'), ...elements(peer, 'moveFromRangeStart')].map(
        (start) => start.attributes.find((attribute) => attribute.localName === 'name')?.value
      );
    for (const peer of [alice, bob]) {
      expect(marks(peer, 'moveTo')).toBe(2);
      expect(marks(peer, 'moveFrom')).toBe(2);
      expect(elements(peer, 'trPr')).toHaveLength(0);
      expect(new Set(names(peer)).size).toBe(1);
    }
    const late = await harness.join(alice, 'late');
    expect(rows(late)).toEqual(rows(alice));
    expect(names(late)).toEqual(names(alice));
  });
});

describe('moving table columns between peers', () => {
  const columnIds = (peer: Peer) => elements(peer, 'gridCol').map((column) => column.id);
  const widths = (peer: Peer) =>
    elements(peer, 'gridCol').map(
      (column) => column.attributes.find((attribute) => attribute.localName === 'w')?.value
    );

  test('a column move shows the same cells and grid on every peer', async () => {
    const { alice, bob } = await harness.pair(DOC);
    const [first, second] = columnIds(alice);
    harness.apply(alice, [
      {
        op: 'moveTableColumns',
        tableId: tableId(alice),
        gridColumnIds: [second!],
        beforeGridColumnId: first!,
      },
    ]);
    harness.expectConverged(alice, bob);
    expect(rows(bob)).toEqual(['A2|A1', 'B2|B1', 'C2|C1', 'D2|D1']);
    expect(widths(bob)).toEqual(['3000', '2000']);
  });

  test('typing in a column the other peer moves at the same time survives', async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOC);
    pause();
    harness.apply(alice, [
      {
        op: 'moveTableColumns',
        tableId: tableId(alice),
        gridColumnIds: [columnIds(alice)[0]!],
        beforeGridColumnId: null,
      },
    ]);
    harness.apply(bob, [
      { op: 'insertText', paragraphId: paragraphId(bob, 'B1'), offset: 2, text: 'z' },
    ]);
    resume();
    harness.expectConverged(alice, bob);
    expect(rows(alice)).toEqual(['A2|A1', 'B2|B1z', 'C2|C1', 'D2|D1']);
  });
});
