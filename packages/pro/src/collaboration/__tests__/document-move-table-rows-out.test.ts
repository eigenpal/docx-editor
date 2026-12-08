/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// moveTableRowsOut between two peers: a row that leaves its table past a paragraph shows the
// same blocks on every peer, a peer's typing in the moved row or in the passed paragraph
// survives, concurrent row edits converge, undo takes back only the mover's move, and the
// result survives a reconnect and a save and reopen.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlNode,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const harness = createPeerHarness('move-table-rows-out-room');
afterEach(() => harness.cleanup());

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string) => `<w:tc>${p(text)}</w:tc>`;
const tr = (label: string) => `<w:tr>${tc(`${label}1`)}${tc(`${label}2`)}</w:tr>`;
const table = (labels: string) =>
  '<w:tbl><w:tblPr><w:jc w:val="center"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/>' +
  `<w:gridCol w:w="3000"/></w:tblGrid>${[...labels].map(tr).join('')}</w:tbl>`;
const DOC = zipDocument(p('before') + table('ABC') + p('after') + '<w:sectPr/>');

type Element = Exclude<OoxmlNode, { kind: 'textValue' }>;

const bodyOf = (root: OoxmlNode): Element =>
  (root as Element).children.find(
    (child) => child.kind !== 'textValue' && child.localName === 'body'
  ) as Element;

/** The body's blocks: `P:text` or `T[A1|A2,B1|B2]`. */
function blocksOf(root: OoxmlNode): string[] {
  return bodyOf(root)
    .children.filter(
      (node) =>
        node.kind !== 'textValue' &&
        node.localName !== 'sectPr' &&
        !node.localName.endsWith('RangeEnd')
    )
    .map((node) => {
      const element = node as Element;
      if (element.localName !== 'tbl') return `P:${nodeText(element)}`;
      const rows = element.children.filter(
        (child) => child.kind !== 'textValue' && child.localName === 'tr'
      ) as Element[];
      return `T[${rows
        .map((row) =>
          row.children
            .filter((cell) => cell.kind !== 'textValue' && cell.localName === 'tc')
            .map(nodeText)
            .join('|')
        )
        .join(',')}]`;
    });
}

const mainRoot = (peer: Peer) => harness.packageOf(peer).parts.get('/word/document.xml')!.root;
const blocks = (peer: Peer) => blocksOf(mainRoot(peer));

function elements(peer: Peer, localName: string): Element[] {
  const found: Element[] = [];
  walk(mainRoot(peer), (node) => {
    if (node.kind !== 'textValue' && node.localName === localName) found.push(node);
  });
  return found;
}

/** The table holding the row whose first cell starts with `label`, and that row. */
function rowOf(peer: Peer, label: string): { tableId: string; rowId: string } {
  for (const tbl of elements(peer, 'tbl')) {
    const row = tbl.children.find(
      (child) =>
        child.kind !== 'textValue' &&
        child.localName === 'tr' &&
        nodeText(child).startsWith(`${label}1`)
    );
    if (row) return { tableId: tbl.id, rowId: row.id };
  }
  throw new Error(`no row ${label}`);
}

const out = (
  peer: Peer,
  labels: string[],
  direction: 'up' | 'down',
  extra: Partial<Extract<TreeDocOp, { op: 'moveTableRowsOut' }>> = {}
): TreeDocOp => ({
  op: 'moveTableRowsOut',
  tableId: rowOf(peer, labels[0]!).tableId,
  rowIds: labels.map((label) => rowOf(peer, label).rowId),
  direction,
  ...extra,
});

function paragraphId(peer: Peer, text: string): string {
  const found = elements(peer, 'p').find((node) => nodeText(node) === text);
  if (!found) throw new Error(`no paragraph ${text}`);
  return found.id;
}

const type = (peer: Peer, text: string, offset: number, inserted: string): TreeDocOp => ({
  op: 'insertText',
  paragraphId: paragraphId(peer, text),
  offset,
  text: inserted,
});

describe('moving table rows out of their table between peers', () => {
  test('the moved row shows in its new table on every peer and a late joiner', async () => {
    const { alice, bob } = await harness.pair(DOC);
    harness.apply(alice, [out(alice, ['A'], 'up')]);
    const expected = ['T[A1|A2]', 'P:before', 'T[B1|B2,C1|C2]', 'P:after'];
    expect(blocks(alice)).toEqual(expected);
    expect(blocks(bob)).toEqual(expected);
    const late = await harness.join(alice, 'late');
    expect(blocks(late)).toEqual(expected);
    harness.expectConverged(alice, bob);
  });

  test('down past the last paragraph adds the same closing paragraph on every peer', async () => {
    const { alice, bob } = await harness.pair(DOC);
    harness.apply(alice, [out(alice, ['C'], 'down')]);
    expect(blocks(bob)).toEqual(['P:before', 'T[A1|A2,B1|B2]', 'P:after', 'T[C1|C2]', 'P:']);
    harness.expectConverged(alice, bob);
  });

  test('typing in the row the other peer moves out at the same time survives', async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOC);
    pause();
    harness.apply(alice, [out(alice, ['A'], 'up')]);
    harness.apply(bob, [type(bob, 'A2', 2, 'x')]);
    resume();
    harness.expectConverged(alice, bob);
    expect(blocks(alice)).toEqual(['T[A1|A2x]', 'P:before', 'T[B1|B2,C1|C2]', 'P:after']);
  });

  test('typing in the passed paragraph and in the source table converges', async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOC);
    pause();
    harness.apply(alice, [out(alice, ['C'], 'down')]);
    harness.apply(bob, [type(bob, 'after', 5, '!'), type(bob, 'B1', 2, 'y')]);
    resume();
    harness.expectConverged(alice, bob);
    expect(blocks(bob)).toEqual(['P:before', 'T[A1|A2,B1y|B2]', 'P:after!', 'T[C1|C2]', 'P:']);
  });

  test('a row move inside the table while the other peer moves a row out keeps every row once', async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOC);
    pause();
    harness.apply(alice, [out(alice, ['A'], 'up')]);
    const source = rowOf(bob, 'C');
    harness.apply(bob, [
      {
        op: 'moveTableRows',
        tableId: source.tableId,
        rowIds: [source.rowId],
        beforeRowId: rowOf(bob, 'B').rowId,
      },
    ]);
    resume();
    harness.expectConverged(alice, bob);
    const rows = blocks(alice).filter((block) => block.startsWith('T['));
    expect(
      rows
        .join(',')
        .match(/[ABC]1\|[ABC]2/g)!
        .sort()
    ).toEqual(['A1|A2', 'B1|B2', 'C1|C2']);
  });

  test('a move out while the other peer deletes the row converges on the deletion', async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOC);
    pause();
    harness.apply(alice, [out(alice, ['A'], 'up')]);
    const target = rowOf(bob, 'A');
    harness.apply(bob, [{ op: 'deleteTableRow', tableId: target.tableId, rowId: target.rowId }]);
    resume();
    harness.expectConverged(alice, bob);
    // Both peers keep the new table, now without rows: a concurrent deletion of every row of
    // a table leaves the same shell.
    expect(blocks(alice)).toEqual(['T[]', 'P:before', 'T[B1|B2,C1|C2]', 'P:after']);
  });

  test('a move out while the other peer deletes the whole table converges', async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOC);
    pause();
    harness.apply(alice, [out(alice, ['A'], 'up')]);
    harness.apply(bob, [{ op: 'deleteBlock', blockId: rowOf(bob, 'B').tableId }]);
    resume();
    harness.expectConverged(alice, bob);
    expect(blocks(alice)).toEqual(blocks(bob));
    expect(blocks(alice).join(' ')).not.toContain('B1');
  });

  test('an undo takes back the move out and keeps the other peer typing', async () => {
    const { alice, bob } = await harness.pair(DOC);
    harness.apply(alice, [out(alice, ['C'], 'down')]);
    harness.apply(bob, [type(bob, 'C1', 2, 'z')]);
    expect(alice.room.session.undo()).toBe(true);
    harness.expectConverged(alice, bob);
    expect(blocks(bob)).toEqual(['P:before', 'T[A1|A2,B1|B2,C1z|C2]', 'P:after']);
    expect(alice.room.session.redo()).toBe(true);
    harness.expectConverged(alice, bob);
    expect(blocks(bob)).toEqual(['P:before', 'T[A1|A2,B1|B2]', 'P:after', 'T[C1z|C2]', 'P:']);
  });

  test('rows that join the table beyond converge, and the emptied table is gone', async () => {
    const doc = zipDocument(
      p('before') + table('A') + p('mid') + table('XY') + p('after') + '<w:sectPr/>'
    );
    const { alice, bob } = await harness.pair(doc);
    harness.apply(alice, [out(alice, ['A'], 'down')]);
    harness.expectConverged(alice, bob);
    expect(blocks(bob)).toEqual(['P:before', 'P:mid', 'T[A1|A2,X1|X2,Y1|Y2]', 'P:after']);
    expect(alice.room.session.undo()).toBe(true);
    harness.expectConverged(alice, bob);
    expect(blocks(bob)).toEqual(['P:before', 'T[A1|A2]', 'P:mid', 'T[X1|X2,Y1|Y2]', 'P:after']);
  });

  test('a row joining a table below its header row converges, undoes, and survives reopen', async () => {
    // What a row move down plans beside a table with a header row (w:tblHeader, 17.4.49): the
    // row joins that table and moves below the header row, in one edit.
    const headed =
      '<w:tbl><w:tblPr><w:jc w:val="center"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/>' +
      '<w:gridCol w:w="3000"/></w:tblGrid>' +
      `<w:tr><w:trPr><w:tblHeader/></w:trPr>${tc('X1')}${tc('X2')}</w:tr>${tr('Y')}</w:tbl>`;
    const doc = zipDocument(
      p('before') + table('AB') + p('mid') + headed + p('after') + '<w:sectPr/>'
    );
    const { alice, bob, pause, resume } = await harness.pair(doc);
    pause();
    const target = rowOf(alice, 'X').tableId;
    harness.apply(alice, [
      out(alice, ['B'], 'down'),
      {
        op: 'moveTableRows',
        tableId: target,
        rowIds: [rowOf(alice, 'B').rowId],
        beforeRowId: rowOf(alice, 'Y').rowId,
      },
    ]);
    harness.apply(bob, [type(bob, 'X1', 2, 'h'), type(bob, 'B2', 2, 'b')]);
    resume();
    harness.expectConverged(alice, bob);
    const expected = ['P:before', 'T[A1|A2]', 'P:mid', 'T[X1h|X2,B1|B2b,Y1|Y2]', 'P:after'];
    expect(blocks(bob)).toEqual(expected);
    const reopened = readOoxmlPackage(writeOoxmlPackage(harness.packageOf(bob)));
    if (!reopened.ok) throw new Error(reopened.reason);
    expect(blocksOf(reopened.package.parts.get(reopened.package.mainDocumentPart)!.root)).toEqual(
      expected
    );
    expect(alice.room.session.undo()).toBe(true);
    harness.expectConverged(alice, bob);
    expect(blocks(bob)).toEqual([
      'P:before',
      'T[A1|A2,B1|B2b]',
      'P:mid',
      'T[X1h|X2,Y1|Y2]',
      'P:after',
    ]);
  });

  test('a row leaving a table up past its header row converges and undoes', async () => {
    // The reverse step: the first body row goes to the top, then out of the table, in one edit.
    const headed =
      '<w:tbl><w:tblPr><w:jc w:val="center"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/>' +
      '<w:gridCol w:w="3000"/></w:tblGrid>' +
      `<w:tr><w:trPr><w:tblHeader/></w:trPr>${tc('X1')}${tc('X2')}</w:tr>${tr('B')}${tr('Y')}</w:tbl>`;
    const doc = zipDocument(
      p('before') + table('A') + p('mid') + headed + p('after') + '<w:sectPr/>'
    );
    const { alice, bob, pause, resume } = await harness.pair(doc);
    pause();
    const source = rowOf(alice, 'B');
    harness.apply(alice, [
      {
        op: 'moveTableRows',
        tableId: source.tableId,
        rowIds: [source.rowId],
        beforeRowId: rowOf(alice, 'X').rowId,
      },
      { op: 'moveTableRowsOut', tableId: source.tableId, rowIds: [source.rowId], direction: 'up' },
    ]);
    harness.apply(bob, [type(bob, 'X1', 2, 'h'), type(bob, 'B2', 2, 'b')]);
    resume();
    harness.expectConverged(alice, bob);
    expect(blocks(bob)).toEqual([
      'P:before',
      'T[A1|A2,B1|B2b]',
      'P:mid',
      'T[X1h|X2,Y1|Y2]',
      'P:after',
    ]);
    expect(alice.room.session.undo()).toBe(true);
    harness.expectConverged(alice, bob);
    expect(blocks(bob)).toEqual([
      'P:before',
      'T[A1|A2]',
      'P:mid',
      'T[X1h|X2,B1|B2b,Y1|Y2]',
      'P:after',
    ]);
  });

  test('a suggested move out shows the moved-paragraph form on every peer', async () => {
    const { alice, bob } = await harness.pair(DOC);
    harness.apply(alice, [out(alice, ['A'], 'up', { revision: { author: 'Alice' } })]);
    harness.expectConverged(alice, bob);
    expect(blocks(bob)).toEqual(['T[A1|A2]', 'P:before', 'T[A1|A2,B1|B2,C1|C2]', 'P:after']);
    // The new table holds `w:moveTo` paragraphs and no row or table marker; the source keeps a
    // `w:moveFrom` copy (17.13.5.21 to 17.13.5.28).
    const marks = (peer: Peer, name: string) =>
      elements(peer, 'rPr').filter((rPr) =>
        rPr.children.some((child) => child.kind !== 'textValue' && child.localName === name)
      ).length;
    expect(marks(bob, 'moveTo')).toBe(2);
    expect(marks(bob, 'moveFrom')).toBe(2);
    expect(elements(bob, 'trPr')).toHaveLength(0);
    expect(elements(bob, 'moveToRangeEnd')).toHaveLength(1);
    expect(elements(bob, 'moveFromRangeEnd')).toHaveLength(1);
  });

  test('moves out made while disconnected converge on reconnect and survive save and reopen', async () => {
    const { alice, bob, pause, resume } = await harness.pair(DOC);
    pause();
    harness.apply(alice, [out(alice, ['A'], 'up')]);
    harness.apply(bob, [out(bob, ['C'], 'down')]);
    resume();
    harness.expectConverged(alice, bob);
    const expected = ['T[A1|A2]', 'P:before', 'T[B1|B2]', 'P:after', 'T[C1|C2]', 'P:'];
    expect(blocks(alice)).toEqual(expected);
    const reopened = readOoxmlPackage(writeOoxmlPackage(harness.packageOf(bob)));
    if (!reopened.ok) throw new Error(reopened.reason);
    expect(blocksOf(reopened.package.parts.get(reopened.package.mainDocumentPart)!.root)).toEqual(
      expected
    );
  });
});
