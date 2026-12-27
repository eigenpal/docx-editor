/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A merge can omit the only paragraph (w:p, CT_P, ECMA-376 Part 1
// §17.3.1.22) in a blank cell (w:tc, CT_Tc, §17.4.65). Which content
// the same history step deleted matters when the paragraph comes back.
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import { type OoxmlNode, type TreeDocOp } from '@docx-editor.dev/core/store';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { withdrawnText } from '../document/paragraph-text-deletions.ts';

const room = createPeerHarness('cell-merge-history', undefined, {
  alice: 100,
  bob: 200,
  late: 300,
});
const start = 1_800_000_000_000;
afterEach(() => {
  room.cleanup();
  setSystemTime();
});

const run = (t: string) => '<w:r><w:t>' + t + '</w:t></w:r>';
const p = (t: string) => '<w:p>' + run(t) + '</w:p>';
const tc = (body: string) => '<w:tc>' + body + '</w:tc>';
const blank = '<w:p/>';

// Give the final section (w:sectPr, CT_SectPr, §17.6.17) an existing
// margin (w:pgMar, CT_PageMar, §17.6.11). A second writer can then
// supersede a margin edit without leaving a new element to undo.
function pair(content = blank, wide = false) {
  setSystemTime(new Date(start));
  const first = wide ? '<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' : '';
  return room.pair(
    zipDocument(
      '<w:tbl><w:tblPr/><w:tblGrid>' +
        '<w:gridCol w:w="2000"/>'.repeat(3) +
        '</w:tblGrid>' +
        '<w:tr>' +
        tc(first + p('a')) +
        tc(content) +
        (wide ? '' : tc(p('c'))) +
        '</w:tr>' +
        '<w:tr>' +
        tc(blank) +
        tc(p('e')) +
        tc(p('f')) +
        '</w:tr></w:tbl>' +
        p('Tail') +
        '<w:sectPr><w:pgMar w:top="720" w:right="720" w:bottom="720" w:left="720"/></w:sectPr>'
    )
  );
}

function nodes(peer: Peer, kind: string): OoxmlNode[] {
  const all: OoxmlNode[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind !== 'textValue' && node.localName === kind) all.push(node);
  });
  return all;
}

function merge(peer: Peer, other = 1): TreeDocOp {
  const cells = nodes(peer, 'tc');
  return {
    op: 'mergeTableCells',
    tableId: nodes(peer, 'tbl')[0]!.id,
    cellIds: [cells[0]!.id, cells[other]!.id],
  };
}

function type(peer: Peer, at: number) {
  room.apply(peer, [
    { op: 'insertText', paragraphId: room.paragraphIdAt(peer, at), offset: 0, text: 'XY' },
  ]);
}

function blocked({ room: { session }, ydoc }: Peer) {
  const state = Y.encodeStateAsUpdate(ydoc);
  expect(session.canRedo()).toBe(false);
  expect(session.redo()).toBe(false);
  expect(Y.encodeStateAsUpdate(ydoc)).toEqual(state);
}

test('redo accepts a run only when the step removed every character from the same writer', () => {
  const doc = new Y.Doc();
  const removed = withdrawnText(doc, undefined, [
    { client: 1, from: 11, to: 15 },
    { client: 1, from: 4, to: 8 },
    { client: 1, from: 8, to: 10 },
    { client: 2, from: 10, to: 11 },
  ]);
  expect(removed(1, 4, 10)).toBe(true);
  expect(removed(1, 9)).toBe(true);
  expect(removed(1, 10)).toBe(false);
  expect(removed(1, 9, 12)).toBe(false);
  expect(removed(1, 4, 11)).toBe(false);
  expect(removed(2, 10, 11)).toBe(true);
  expect(removed(2, 10, 12)).toBe(false);
  doc.destroy();
});

// The tab (w:tab, CT_Empty, §17.3.3.32) and break (w:br, CT_Br,
// §17.3.3.1) each take one position. A hyperlink (w:hyperlink,
// CT_Hyperlink, §17.16.22) wraps the text.
for (const [kind, content, length, join] of [
  ['tab', '<w:p><w:r><w:t>x</w:t><w:tab/><w:t>y</w:t></w:r></w:p>', 3, false],
  ['break', '<w:p><w:r><w:t>x</w:t><w:br/><w:t>y</w:t></w:r></w:p>', 3, false],
  ['hyperlink', '<w:p><w:hyperlink w:anchor="q">' + run('xy') + '</w:hyperlink></w:p>', 2, false],
  ['two paragraphs', p('x') + p('y'), 2, true],
  ['empty last paragraph', p('x') + blank, 1, true],
  ['two empty paragraphs', blank + blank, 0, true],
] as const) {
  test('redo clears only the restored content of a group with ' + kind, async () => {
    const { alice, bob } = await pair(content);
    const history = alice.room.session;
    const firstId = room.paragraphIdAt(alice, 1);
    const group = history.beginUndoGroup();
    if (join)
      room.apply(alice, [
        { op: 'joinParagraphs', firstId, secondId: room.paragraphIdAt(alice, 2) },
      ]);
    if (length)
      room.apply(alice, [{ op: 'deleteText', paragraphId: firstId, start: 0, end: length }]);
    room.apply(alice, [merge(alice)]);
    group.end();
    expect(history.undo()).toBe(true);
    expect(history.canRedo()).toBe(true);
    type(bob, join ? 2 : 1);
    blocked(alice);
    expect(nodeText(nodes(alice, 'tc')[1]!)).toContain('XY');
    room.expectConverged(alice, bob);
    expect(bob.room.session.undo()).toBe(true);
    expect(history.redo()).toBe(true);
    expect(nodes(alice, 'tc').map(nodeText)).toEqual(['a', 'c', '', 'e', 'f']);
    room.expectConverged(alice, bob);
  });
}

// Deleting text leaves w:proofErr (CT_ProofErr, §17.13.8.1) intact.
// A single capture window can include both edits without an explicit group.
test('redo clears the restored word between proofing marks', async () => {
  const { alice, bob } = await pair(
    '<w:p><w:proofErr w:type="spellStart"/>' + run('teh') + '<w:proofErr w:type="spellEnd"/></w:p>'
  );
  const paragraphId = room.paragraphIdAt(alice, 1);
  room.apply(alice, [{ op: 'deleteText', paragraphId, start: 0, end: 3 }]);
  room.apply(alice, [merge(alice)]);
  const history = alice.room.session;
  expect(history.undo()).toBe(true);
  expect(nodeText(nodes(alice, 'tc')[1]!)).toBe('teh');
  expect(nodes(alice, 'proofErr')).toHaveLength(2);
  expect(history.canRedo()).toBe(true);
  type(bob, 1);
  blocked(alice);
  expect(bob.room.session.undo()).toBe(true);
  expect(history.redo()).toBe(true);
  expect(nodes(alice, 'tc').map(nodeText)).toEqual(['a', 'c', '', 'e', 'f']);
  room.expectConverged(alice, bob);
});

// An empty w:r (CT_R, §17.3.2.25) can have its own inline position.
// Check a block w:sdt (CT_SdtBlock, §17.5.2.29) and a nested table
// (w:tbl, CT_Tbl, §17.4.37) with a deleted w:tr (CT_Row, §17.4.78).
for (const block of ['paragraph', 'control', 'nested row']) {
  test('check the content of a removed ' + block + ' on each redo', async () => {
    const paragraph = '<w:p>' + run('x') + '<w:r><w:tab/></w:r><w:r/></w:p>';
    const control = '<w:sdt><w:sdtPr/><w:sdtContent>' + paragraph + '</w:sdtContent></w:sdt>';
    const table =
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="900"/></w:tblGrid><w:tr>' +
      tc(blank) +
      '</w:tr><w:tr>' +
      tc(paragraph) +
      '</w:tr></w:tbl>';
    const nested = block === 'nested row';
    const { alice, bob } = await pair(
      (nested ? table : block === 'control' ? control : paragraph) + blank
    );
    const history = alice.room.session;
    const group = history.beginUndoGroup();
    if (block === 'control') {
      room.apply(alice, [
        { op: 'removeContentControl', controlId: nodes(alice, 'sdt')[0]!.id, keepContent: false },
      ]);
    } else {
      const blockId = nodes(alice, nested ? 'tbl' : 'p')[1]!.id;
      if (nested)
        room.apply(alice, [
          { op: 'deleteTableRow', rowId: nodes(alice, 'tr')[2]!.id, tableId: blockId },
        ]);
      room.apply(alice, [{ op: 'deleteBlock', blockId }]);
    }
    room.apply(alice, [merge(alice)]);
    group.end();
    for (let cycle = 0; cycle < 2; cycle++) {
      expect(history.undo()).toBe(true);
      expect(nodeText(nodes(alice, 'tc')[1]!)).toBe('x');
      expect(nodes(alice, 'tab')).toHaveLength(1);
      expect(history.canRedo()).toBe(true);
      type(bob, nested ? 2 : 1);
      blocked(alice);
      expect(nodeText(nodes(alice, 'tc')[1]!)).toBe('XYx');
      expect(bob.room.session.undo()).toBe(true);
      expect(history.redo()).toBe(true);
      expect(nodes(alice, 'tc').map(nodeText)).toEqual(['a', 'c', '', 'e', 'f']);
      room.expectConverged(alice, bob);
    }
  });
}

test('undo cannot skip a vertical merge under a superseded margin edit', async () => {
  const { alice, bob } = await pair();
  const history = alice.room.session;
  room.apply(alice, [merge(alice, 3)]);
  setSystemTime(new Date(start + 60_000));
  room.apply(alice, [{ op: 'setSectionProperties', marginTopTwips: 1000 }]);
  room.apply(bob, [{ op: 'setSectionProperties', marginTopTwips: 2000 }]);
  expect(history.undo()).toBe(true);
  expect(nodes(alice, 'vMerge')).toHaveLength(2);
  expect(history.undo()).toBe(true);
  expect(nodes(alice, 'vMerge')).toHaveLength(0);
  type(bob, 3);
  blocked(alice);
  const late = await room.joinDetached(bob, 'late');
  expect(nodes(late, 'vMerge')).toHaveLength(0);
  expect(nodeText(nodes(late, 'tc')[3]!)).toBe('XY');
  room.expectConverged(alice, late);
});

test('a detached editor still checks text received after the last Redo read', async () => {
  const { alice, bob } = await pair();
  room.apply(alice, [merge(alice)]);
  expect(alice.room.session.undo()).toBe(true);
  expect(alice.room.session.canRedo()).toBe(true);
  alice.detach();
  type(bob, 1);
  blocked(alice);
  expect(nodeText(nodes(bob, 'tc')[1]!)).toBe('XY');
});

// A change to w:tblGrid (CT_TblGrid, §17.4.48) can also increase a
// w:gridSpan (CT_DecimalNumber, §17.4.17) without merging cells.
test('a column insertion followed by a deletion does not count as a merge', async () => {
  const { alice, bob } = await pair(blank, true);
  const grid = nodes(alice, 'gridCol');
  const tableId = nodes(alice, 'tbl')[0]!.id;
  room.apply(alice, [
    { op: 'insertTableColumn', tableId, gridColumnId: grid[0]!.id, where: 'right' },
    { op: 'deleteTableColumn', tableId, gridColumnId: grid[2]!.id },
  ]);
  expect(alice.room.session.undo()).toBe(true);
  type(bob, 1);
  expect(alice.room.session.redo()).toBe(true);
  expect(nodes(alice, 'tc').map(nodeText)).toEqual(['a', '', '', 'e']);
  expect(alice.room.session.undo()).toBe(true);
  expect(nodeText(nodes(alice, 'tc')[1]!)).toBe('XY');
  room.expectConverged(alice, bob);
});
