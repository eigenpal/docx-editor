/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Bob adds a row, column, or table, and Alice lists it again: she moves it, or deletes it and
// undoes the deletion. When Bob then undoes the insertion, the whole row, column, or table
// goes on every replica, in both client-ID orders, and no empty shell stays: no `w:tr` (CT_Row,
// ECMA-376 Part 1 §17.4.78) with no cells, no `w:tc` (CT_Tc, §17.4.65) with no paragraph, no
// `w:tbl` (CT_Tbl, §17.4.37) with no rows, and no extra `w:gridCol` (CT_TblGridCol, §17.4.16).
// Bob's redo shows it again.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlElement,
  type OoxmlNode,
  type OoxmlPackage,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import * as Y from 'yjs';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';

const ORDERS = [
  { label: 'alice has the lower client ID', ids: { alice: 10, bob: 20 } },
  { label: 'alice has the higher client ID', ids: { alice: 20, bob: 10 } },
] as const;

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (label: string) =>
  `<w:tr><w:tc>${p(`${label}1`)}</w:tc><w:tc>${p(`${label}2`)}</w:tc></w:tr>`;
const DOC = zipDocument(
  p('Before') +
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    `${row('a')}${row('b')}</w:tbl>${p('After')}<w:sectPr/>`
);
const START = ['Before', 'grid 2: a1|a2, b1|b2', 'After'];

function bodyOf(pkg: OoxmlPackage): OoxmlElement {
  const root = pkg.parts.get(pkg.mainDocumentPart)!.root;
  return named(root, 'body')[0]!;
}

function named(root: OoxmlNode, localName: string): OoxmlElement[] {
  if (root.kind === 'textValue') return [];
  const inside = root.children.flatMap((child) => named(child, localName));
  return root.localName === localName ? [root, ...inside] : inside;
}

const childrenNamed = (parent: OoxmlElement, localName: string): OoxmlElement[] =>
  parent.children.flatMap((child) =>
    child.kind !== 'textValue' && child.localName === localName ? [child] : []
  );

/** Each block of the body: a paragraph's text, or a table's grid and rows, shells included. */
function blocksOf(pkg: OoxmlPackage): string[] {
  const cellText = (cell: OoxmlElement): string => {
    const paragraphs = childrenNamed(cell, 'p');
    return paragraphs.length === 0 ? '<no paragraph>' : paragraphs.map(nodeText).join('/');
  };
  return bodyOf(pkg).children.flatMap((block) => {
    if (block.kind === 'textValue' || block.localName === 'sectPr') return [];
    if (block.localName !== 'tbl') return [nodeText(block)];
    const rows = childrenNamed(block, 'tr').map((tableRow) => {
      const cells = childrenNamed(tableRow, 'tc');
      return cells.length === 0 ? '<no cells>' : cells.map(cellText).join('|');
    });
    return [`grid ${named(block, 'gridCol').length}: ${rows.join(', ') || '<no rows>'}`];
  });
}

async function openRoom(ids: Readonly<Record<string, number>>) {
  const harness = createPeerHarness('undo-relisted-tables', { offlineEditing: true }, ids);
  cleanups.push(harness.cleanup);
  const { alice, bob, pause, resume } = await harness.pair(DOC);
  /** Both replicas and the file each of them saves show `blocks`. */
  const expectShown = (blocks: readonly string[]): void => {
    harness.expectConverged(alice, bob);
    for (const peer of [alice, bob]) {
      const pkg = harness.packageOf(peer);
      expect(blocksOf(pkg)).toEqual([...blocks]);
      const reopened = readOoxmlPackage(writeOoxmlPackage(pkg));
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(blocksOf(reopened.package)).toEqual([...blocks]);
    }
  };
  const tableOf = (peer: Peer, index = 0) => named(bodyOf(harness.packageOf(peer)), 'tbl')[index]!;
  const together = (...actions: readonly (() => void)[]): void => {
    pause();
    for (const action of actions) action();
    resume();
  };
  return { harness, alice, bob, together, expectShown, tableOf };
}

type Room = Awaited<ReturnType<typeof openRoom>>;

interface Addition {
  /** What Bob adds. */
  readonly add: (room: Room) => TreeDocOp;
  /** How Alice deletes it. */
  readonly remove: (room: Room) => TreeDocOp;
  readonly added: readonly string[];
  /** How the document reads while Alice's deletion stands. */
  readonly removed: readonly string[];
}

const rowId = (table: OoxmlElement, index: number) => named(table, 'tr')[index]!.id;
const columnId = (table: OoxmlElement, index: number) => named(table, 'gridCol')[index]!.id;

const ADDITIONS: Readonly<Record<string, Addition>> = {
  row: {
    add: ({ bob, tableOf }) => {
      const table = tableOf(bob);
      return { op: 'insertTableRow', tableId: table.id, rowId: rowId(table, 0), where: 'below' };
    },
    remove: ({ alice, tableOf }) => {
      const table = tableOf(alice);
      return { op: 'deleteTableRow', tableId: table.id, rowId: rowId(table, 1) };
    },
    added: ['Before', 'grid 2: a1|a2, |, b1|b2', 'After'],
    removed: START,
  },
  column: {
    add: ({ bob, tableOf }) => {
      const table = tableOf(bob);
      const gridColumnId = columnId(table, 0);
      return { op: 'insertTableColumn', tableId: table.id, gridColumnId, where: 'right' };
    },
    remove: ({ alice, tableOf }) => {
      const table = tableOf(alice);
      return { op: 'deleteTableColumn', tableId: table.id, gridColumnId: columnId(table, 1) };
    },
    added: ['Before', 'grid 3: a1||a2, b1||b2', 'After'],
    removed: START,
  },
  table: {
    add: ({ harness, bob }) => ({
      op: 'insertTable',
      beforeParagraphId: childrenNamed(bodyOf(harness.packageOf(bob)), 'p')[1]!.id,
      rows: 1,
      cols: 2,
      columnWidthTwips: 2000,
    }),
    remove: ({ alice, tableOf }) => ({ op: 'deleteBlock', blockId: tableOf(alice, 1).id }),
    added: ['Before', 'grid 2: a1|a2, b1|b2', '', 'grid 2: |', 'After'],
    // The paragraph between the two tables stays with the insertion.
    removed: ['Before', 'grid 2: a1|a2, b1|b2', '', 'After'],
  },
};

describe.each(ORDERS)('undoing an insertion that a peer listed again: $label', ({ ids }) => {
  const undo = (peer: Peer) => peer.room.session.undo();
  const redo = (peer: Peer) => peer.room.session.redo();

  for (const [name, { add, remove, added, removed }] of Object.entries(ADDITIONS)) {
    test(`a ${name} that Alice deleted and restored goes, and the redo shows it`, async () => {
      const room = await openRoom(ids);
      const { harness, alice, bob, expectShown } = room;
      harness.apply(bob, [add(room)]);
      harness.apply(alice, [remove(room)]);
      expectShown(removed);
      undo(alice);
      expectShown(added);
      undo(bob);
      expectShown(START);
      redo(bob);
      expectShown(added);
      // Alice's own steps still work on it, and so does Bob's next undo.
      redo(alice);
      expectShown(removed);
      undo(alice);
      expectShown(added);
      undo(bob);
      expectShown(START);
    });

    test(`a ${name} goes when both undo at the same time`, async () => {
      const room = await openRoom(ids);
      const { harness, alice, bob, together, expectShown } = room;
      harness.apply(bob, [add(room)]);
      harness.apply(alice, [remove(room)]);
      together(
        () => undo(alice),
        () => undo(bob)
      );
      expectShown(START);
      redo(bob);
      expectShown(added);
    });

    test(`a ${name} stays out when Alice restores it after Bob's undo`, async () => {
      const room = await openRoom(ids);
      const { harness, alice, bob, expectShown } = room;
      harness.apply(bob, [add(room)]);
      harness.apply(alice, [remove(room)]);
      undo(bob);
      expectShown(START);
      undo(alice);
      expectShown(START);
      // Her redo deletes it again and her undo takes that back: Bob's undo still stands.
      redo(alice);
      undo(alice);
      expectShown(START);
      redo(bob);
      expectShown(added);
    });

    test(`a ${name} that Alice deleted stays deleted after Bob's undo and redo`, async () => {
      const room = await openRoom(ids);
      const { harness, alice, bob, expectShown } = room;
      harness.apply(bob, [add(room)]);
      harness.apply(alice, [remove(room)]);
      undo(bob);
      expectShown(START);
      redo(bob);
      expectShown(removed);
      undo(alice);
      expectShown(added);
    });
  }

  const moveUp = ({ alice, tableOf }: Room): TreeDocOp => {
    const table = tableOf(alice);
    const rows = named(table, 'tr');
    return {
      op: 'moveTableRows',
      tableId: table.id,
      rowIds: [rows[1]!.id],
      beforeRowId: rows[0]!.id,
    };
  };

  test('a row that Alice filled in and moved goes, and the redo shows it where she put it', async () => {
    const room = await openRoom(ids);
    const { harness, alice, bob, expectShown, tableOf } = room;
    harness.apply(bob, [ADDITIONS.row!.add(room)]);
    const cell = named(named(tableOf(alice), 'tr')[1]!, 'p')[0]!;
    harness.apply(alice, [{ op: 'insertText', paragraphId: cell.id, offset: 0, text: 'Typed' }]);
    harness.apply(alice, [moveUp(room)]);
    const moved = ['Before', 'grid 2: Typed|, a1|a2, b1|b2', 'After'];
    expectShown(moved);
    undo(bob);
    expectShown(START);
    redo(bob);
    expectShown(moved);
  });

  test('a row that Alice moves while Bob undoes it goes', async () => {
    const room = await openRoom(ids);
    const { harness, alice, bob, together, expectShown } = room;
    harness.apply(bob, [ADDITIONS.row!.add(room)]);
    together(
      () => harness.apply(alice, [moveUp(room)]),
      () => undo(bob)
    );
    expectShown(START);
    redo(bob);
    expectShown(['Before', 'grid 2: |, a1|a2, b1|b2', 'After']);
  });

  test('a row that Alice moves out of the table Bob undoes at the same time goes', async () => {
    const room = await openRoom(ids);
    const { harness, alice, bob, together, tableOf } = room;
    const insert = ADDITIONS.table!.add(room);
    if (insert.op !== 'insertTable') throw new Error('expected a table insertion');
    harness.apply(bob, [{ ...insert, rows: 2 }]);
    const table = tableOf(alice, 1);
    together(
      () =>
        harness.apply(alice, [
          {
            op: 'moveTableRowsOut',
            tableId: table.id,
            rowIds: [rowId(table, 1)],
            direction: 'down',
          },
        ]),
      () => undo(bob)
    );
    // Her move made a table and the paragraph after it. Those are hers, so the table stays
    // without a row. A save leaves it out.
    harness.expectConverged(alice, bob);
    for (const peer of [alice, bob]) {
      const pkg = harness.packageOf(peer);
      expect(blocksOf(pkg)).toEqual([...START, 'grid 2: <no rows>', '']);
      const reopened = readOoxmlPackage(writeOoxmlPackage(pkg));
      if (!reopened.ok) throw new Error(reopened.reason);
      expect(blocksOf(reopened.package)).toEqual([...START, '']);
    }
    redo(bob);
    harness.expectConverged(alice, bob);
    // The redo shows both rows in Bob's table.
    expect(blocksOf(harness.packageOf(bob))).toContain('grid 2: |, |');
  });

  test('a table that Alice added a row to and moved goes with her row, as one she did not move does', async () => {
    for (const moves of [false, true]) {
      const room = await openRoom(ids);
      const { harness, alice, bob, expectShown, tableOf } = room;
      harness.apply(bob, [ADDITIONS.table!.add(room)]);
      const table = tableOf(alice, 1);
      harness.apply(alice, [
        { op: 'insertTableRow', tableId: table.id, rowId: rowId(table, 0), where: 'below' },
      ]);
      const cell = named(named(tableOf(alice, 1), 'tr')[1]!, 'p')[0]!;
      harness.apply(alice, [{ op: 'insertText', paragraphId: cell.id, offset: 0, text: 'Hers' }]);
      if (moves) {
        const before = childrenNamed(bodyOf(harness.packageOf(alice)), 'p')[0]!;
        harness.apply(alice, [{ op: 'moveTable', tableId: table.id, beforeBlockId: before.id }]);
      }
      const shown = blocksOf(harness.packageOf(alice));
      expect(shown).toContain('grid 2: |, Hers|');
      undo(bob);
      expectShown(START);
      redo(bob);
      expectShown(shown);
    }
  });

  test('a column that Alice moved goes, with its grid column', async () => {
    const room = await openRoom(ids);
    const { harness, alice, bob, expectShown, tableOf } = room;
    harness.apply(bob, [ADDITIONS.column!.add(room)]);
    const table = tableOf(alice);
    harness.apply(alice, [
      {
        op: 'moveTableColumns',
        tableId: table.id,
        gridColumnIds: [columnId(table, 1)],
        beforeGridColumnId: null,
      },
    ]);
    const moved = ['Before', 'grid 3: a1|a2|, b1|b2|', 'After'];
    expectShown(moved);
    undo(bob);
    expectShown(START);
    redo(bob);
    expectShown(moved);
  });

  test('a grouped row insertion and cell merge can be redone after the undo', async () => {
    const room = await openRoom(ids);
    const { harness, alice, bob, expectShown, tableOf } = room;
    const group = bob.room.session.beginUndoGroup();
    harness.apply(bob, [ADDITIONS.row!.add(room)]);
    const cells = named(named(tableOf(bob), 'tr')[1]!, 'tc');
    harness.apply(bob, [
      { op: 'mergeTableCells', tableId: tableOf(bob).id, cellIds: cells.map((cell) => cell.id) },
    ]);
    group.end();
    harness.apply(alice, [moveUp(room)]);
    const merged = blocksOf(harness.packageOf(alice));
    undo(bob);
    expectShown(START);
    expect(bob.room.session.canRedo()).toBe(true);
    redo(bob);
    expectShown(merged);
  });

  test('a peer that joins after the undo shows no shell', async () => {
    const room = await openRoom(ids);
    const { harness, alice, bob } = room;
    harness.apply(bob, [ADDITIONS.row!.add(room)]);
    harness.apply(alice, [moveUp(room)]);
    undo(bob);
    const carol = await harness.join(alice, 'carol');
    harness.expectConverged(alice, carol);
    expect(blocksOf(harness.packageOf(carol))).toEqual(START);
  });
});

// Alice deletes the row, column, or table that Bob added, while Carol moves it. Carol's entry
// lists it, so only the deletion keeps it out. Bob's undo writes its own mark over Alice's
// deletion, and his redo must not take her deletion away with it.
describe.each([
  { alice: 10, bob: 20, carol: 30 },
  { alice: 30, bob: 20, carol: 10 },
  { alice: 20, bob: 30, carol: 10 },
  { alice: 20, bob: 10, carol: 30 },
])('a deletion that the undo of an insertion marked over: %j', (ids) => {
  const undo = (peer: Peer) => peer.room.session.undo();
  const redo = (peer: Peer) => peer.room.session.redo();

  const moveFirst: Readonly<Record<string, (table: OoxmlElement, firstId: string) => TreeDocOp>> = {
    row: (table) => ({
      op: 'moveTableRows',
      tableId: table.id,
      rowIds: [rowId(table, 1)],
      beforeRowId: rowId(table, 0),
    }),
    column: (table) => ({
      op: 'moveTableColumns',
      tableId: table.id,
      gridColumnIds: [columnId(table, 1)],
      beforeGridColumnId: columnId(table, 0),
    }),
    table: (table, firstId) => ({ op: 'moveTable', tableId: table.id, beforeBlockId: firstId }),
  };
  const movedFirst: Readonly<Record<string, readonly string[]>> = {
    row: ['Before', 'grid 2: |, a1|a2, b1|b2', 'After'],
    column: ['Before', 'grid 3: |a1|a2, |b1|b2', 'After'],
    table: ['grid 2: |', 'Before', 'grid 2: a1|a2, b1|b2', '', 'After'],
  };

  async function openThree(name: string) {
    const room = await openRoom(ids);
    const { harness, alice, bob } = room;
    const carol = await harness.joinDetached(alice, 'carol');
    /** Every peer in `peers` gets what the others have. */
    const sync = (...peers: readonly Peer[]): void => {
      for (const from of [...peers, ...peers])
        for (const to of peers)
          if (from !== to)
            Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)));
    };
    const expectAll = (blocks: readonly string[], ...peers: readonly Peer[]): void => {
      for (const peer of peers) {
        harness.expectConverged(peers[0]!, peer);
        expect(blocksOf(harness.packageOf(peer))).toEqual([...blocks]);
      }
    };
    const { add, remove, removed } = ADDITIONS[name]!;
    harness.apply(bob, [add(room)]);
    sync(alice, bob, carol);
    // Alice and Bob stay connected to each other. Carol gets their work with the next sync.
    harness.apply(alice, [remove(room)]);
    const body = bodyOf(harness.packageOf(carol));
    const added = named(body, 'tbl')[name === 'table' ? 1 : 0]!;
    harness.apply(carol, [moveFirst[name]!(added, childrenNamed(body, 'p')[0]!.id)]);
    sync(alice, bob, carol);
    expectAll(removed, alice, bob, carol);
    return { harness, alice, bob, carol, sync, expectAll, removed };
  }

  for (const name of Object.keys(ADDITIONS)) {
    test(`the ${name} stays deleted after Bob's undo and redo when Alice left`, async () => {
      const { harness, alice, bob, carol, sync, expectAll, removed } = await openThree(name);
      harness.leave(alice);
      undo(bob);
      sync(bob, carol);
      expectAll(START, bob, carol);
      redo(bob);
      sync(bob, carol);
      expectAll(removed, bob, carol);
      // The same again, now that the redo left the mark in place.
      undo(bob);
      redo(bob);
      sync(bob, carol);
      expectAll(removed, bob, carol);
    });

    test(`Alice's undo shows the ${name} again after Bob's redo`, async () => {
      const { alice, bob, carol, sync, expectAll, removed } = await openThree(name);
      undo(bob);
      redo(bob);
      sync(alice, bob, carol);
      expectAll(removed, alice, bob, carol);
      undo(alice);
      sync(alice, bob, carol);
      expectAll(movedFirst[name]!, alice, bob, carol);
      undo(bob);
      sync(alice, bob, carol);
      expectAll(START, alice, bob, carol);
      redo(bob);
      sync(alice, bob, carol);
      expectAll(movedFirst[name]!, alice, bob, carol);
    });

    test(`Bob's redo shows the ${name} when Alice took her deletion back first`, async () => {
      const { alice, bob, carol, sync, expectAll } = await openThree(name);
      undo(bob);
      undo(alice);
      sync(alice, bob, carol);
      expectAll(START, alice, bob, carol);
      redo(bob);
      sync(alice, bob, carol);
      expectAll(movedFirst[name]!, alice, bob, carol);
    });
  }
});
