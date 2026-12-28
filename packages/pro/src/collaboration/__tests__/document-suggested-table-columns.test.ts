/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Columns that one participant suggests to insert or delete while another edits the same table.
// Every peer shows the same table and marks, in both client-ID orders, and so does a peer that
// joins later; undo, redo and a decision reach everyone.
//
// `cellDel`, ECMA-376 Part 1 §17.13.5.1; `cellIns`, §17.13.5.2; `gridCol`, §17.4.16.

import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  planRevisionBatch,
  revisionItemsOf,
  type OoxmlElement,
  type OoxmlNode,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const ORDERS = [
  { label: 'alice has the lower client ID', ids: { alice: 10, bob: 20, carol: 30 } },
  { label: 'alice has the higher client ID', ids: { alice: 20, bob: 10, carol: 30 } },
] as const;

type Editor = ReturnType<typeof createDocxEditor>;
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

function harnessWith(ids: Readonly<Record<string, number>>, offlineEditing = false) {
  const harness = createPeerHarness('suggested-table-columns', { offlineEditing }, ids);
  cleanups.push(harness.cleanup);
  return harness;
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
const tableOf = (cell: (text: string) => string) =>
  zipDocument(
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
      `<w:tr>${cell('a1')}${cell('b1')}${cell('c1')}</w:tr><w:tr>${cell('a2')}${cell('b2')}${cell('c2')}</w:tr></w:tbl>` +
      `${p('After')}<w:sectPr/>`
  );
const TABLE = tableOf(tc);
/** The same table with cells that have no `w:tcPr`: the first mark on a cell adds it. */
const BARE_TABLE = tableOf((text) => `<w:tc>${p(text)}</w:tc>`);
const START = [
  ['a1', 'b1', 'c1'],
  ['a2', 'b2', 'c2'],
];

function named(root: OoxmlNode, localName: string): OoxmlElement[] {
  const found: OoxmlElement[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.localName === localName) found.push(node);
    node.children.forEach(visit);
  };
  visit(root);
  return found;
}

/** The marks on a row (`w:trPr`), in the order of the file: `[+]` inserted, `[-]` deleted. */
const rowMarks = (row: OoxmlElement): string =>
  (named(row, 'trPr')[0]?.children ?? [])
    .map((mark) => (mark.kind === 'textValue' ? '' : { ins: '[+]', del: '[-]' }[mark.localName]))
    .join('');
/**
 * Each cell's text, with `+` for each insertion mark and `-` for each deletion mark on it. The
 * marks on a row precede its first cell.
 */
const cellsOf = (root: OoxmlNode): string[][] =>
  named(root, 'tr').map((row) =>
    named(row, 'tc').map(
      (cell, index) =>
        (index === 0 ? rowMarks(row) : '') +
        '+'.repeat(named(cell, 'cellIns').length) +
        '-'.repeat(named(cell, 'cellDel').length) +
        named(cell, 'p').map(nodeText).join('|')
    )
  );
const rootOf = (peer: Peer) => peer.store.bodyStore().part.root;
const by = (peer: Peer) => ({
  author: peer.room.session.identity.name!,
  date: '2026-01-01T00:00:00Z',
});

const deleteColumn = (peer: Peer, index: number, tracked = true): TreeDocOp => ({
  op: 'deleteTableColumn',
  tableId: named(rootOf(peer), 'tbl')[0]!.id,
  gridColumnId: named(rootOf(peer), 'gridCol')[index]!.id,
  ...(tracked ? { revision: by(peer) } : {}),
});
const insertColumn = (peer: Peer, after: number): TreeDocOp => ({
  op: 'insertTableColumn',
  tableId: named(rootOf(peer), 'tbl')[0]!.id,
  gridColumnId: named(rootOf(peer), 'gridCol')[after]!.id,
  where: 'right',
  revision: by(peer),
});
const deleteRow = (peer: Peer, index: number): TreeDocOp => ({
  op: 'deleteTableRow',
  tableId: named(rootOf(peer), 'tbl')[0]!.id,
  rowId: named(rootOf(peer), 'tr')[index]!.id,
  revision: by(peer),
});
const insertRow = (peer: Peer, index: number): TreeDocOp => ({
  op: 'insertTableRow',
  tableId: named(rootOf(peer), 'tbl')[0]!.id,
  rowId: named(rootOf(peer), 'tr')[index]!.id,
  where: 'below',
  revision: by(peer),
});
const type = (peer: Peer, text: string): TreeDocOp => {
  const paragraph = named(rootOf(peer), 'p').find((node) => nodeText(node) === text)!;
  return { op: 'insertText', paragraphId: paragraph.id, offset: text.length, text: '!' };
};

/** The operations that accept or reject every suggestion, none of them refused. */
function decisionOps(peer: Peer, action: 'accept' | 'reject') {
  const plan = planRevisionBatch(peer.store.bodyStore().part, action);
  expect(plan.result.skipped).toEqual([]);
  return plan.ops;
}

interface Race {
  readonly name: string;
  readonly alice: (peer: Peer) => TreeDocOp;
  readonly bob: (peer: Peer) => TreeDocOp;
  readonly merged: string[][];
  readonly accepted: string[][];
  readonly rejected: string[][];
}

const RACES: readonly Race[] = [
  {
    name: 'a suggested deletion and typing in that column',
    alice: (peer) => deleteColumn(peer, 1),
    bob: (peer) => type(peer, 'b2'),
    merged: [
      ['a1', '-b1', 'c1'],
      ['a2', '-b2!', 'c2'],
    ],
    accepted: [
      ['a1', 'c1'],
      ['a2', 'c2'],
    ],
    rejected: [
      ['a1', 'b1', 'c1'],
      ['a2', 'b2!', 'c2'],
    ],
  },
  {
    name: 'a suggested insertion and typing beside it',
    alice: (peer) => insertColumn(peer, 1),
    bob: (peer) => type(peer, 'b1'),
    merged: [
      ['a1', 'b1!', '+', 'c1'],
      ['a2', 'b2', '+', 'c2'],
    ],
    accepted: [
      ['a1', 'b1!', '', 'c1'],
      ['a2', 'b2', '', 'c2'],
    ],
    rejected: [
      ['a1', 'b1!', 'c1'],
      ['a2', 'b2', 'c2'],
    ],
  },
  {
    name: 'suggested deletions of two columns',
    alice: (peer) => deleteColumn(peer, 0),
    bob: (peer) => deleteColumn(peer, 2),
    merged: [
      ['-a1', 'b1', '-c1'],
      ['-a2', 'b2', '-c2'],
    ],
    accepted: [['b1'], ['b2']],
    rejected: START,
  },
  {
    name: 'suggested deletions of one column',
    alice: (peer) => deleteColumn(peer, 1),
    bob: (peer) => deleteColumn(peer, 1),
    merged: [
      ['a1', '--b1', 'c1'],
      ['a2', '--b2', 'c2'],
    ],
    accepted: [
      ['a1', 'c1'],
      ['a2', 'c2'],
    ],
    rejected: START,
  },
  {
    name: 'a suggested deletion of a column and of a row across it',
    alice: (peer) => deleteColumn(peer, 1),
    bob: (peer) => deleteRow(peer, 0),
    merged: [
      ['[-]a1', '-b1', 'c1'],
      ['a2', '-b2', 'c2'],
    ],
    accepted: [['a2', 'c2']],
    rejected: START,
  },
  {
    // The new row does not know of the deletion yet, so accepting both keeps its cell, as a
    // direct deletion at the same time as a new row does.
    name: 'a suggested deletion of a column and a suggested row across it',
    alice: (peer) => deleteColumn(peer, 1),
    bob: (peer) => insertRow(peer, 0),
    merged: [
      ['a1', '-b1', 'c1'],
      ['[+]', '', ''],
      ['a2', '-b2', 'c2'],
    ],
    accepted: [
      ['a1', 'c1'],
      ['', '', ''],
      ['a2', 'c2'],
    ],
    rejected: START,
  },
  {
    name: 'a suggested column and a suggested row across it',
    alice: (peer) => insertColumn(peer, 1),
    bob: (peer) => insertRow(peer, 0),
    merged: [
      ['a1', 'b1', '+', 'c1'],
      ['[+]', '', ''],
      ['a2', 'b2', '+', 'c2'],
    ],
    accepted: [
      ['a1', 'b1', '', 'c1'],
      ['', '', ''],
      ['a2', 'b2', '', 'c2'],
    ],
    rejected: START,
  },
  {
    name: 'a suggested insertion and a suggested deletion beside it',
    alice: (peer) => insertColumn(peer, 0),
    bob: (peer) => deleteColumn(peer, 1),
    merged: [
      ['a1', '+', '-b1', 'c1'],
      ['a2', '+', '-b2', 'c2'],
    ],
    accepted: [
      ['a1', '', 'c1'],
      ['a2', '', 'c2'],
    ],
    rejected: START,
  },
  {
    name: 'a suggested deletion and a direct deletion of one column',
    alice: (peer) => deleteColumn(peer, 1),
    bob: (peer) => deleteColumn(peer, 1, false),
    merged: [
      ['a1', 'c1'],
      ['a2', 'c2'],
    ],
    accepted: [
      ['a1', 'c1'],
      ['a2', 'c2'],
    ],
    rejected: [
      ['a1', 'c1'],
      ['a2', 'c2'],
    ],
  },
];

for (const { label, ids } of ORDERS) {
  describe(`concurrent column suggestions, when ${label}`, () => {
    for (const race of RACES)
      for (const action of ['accept', 'reject'] as const)
        test(`${race.name}: every peer agrees, and can ${action} it`, async () => {
          const harness = harnessWith(ids);
          const { alice, bob, pause, resume } = await harness.pair(TABLE);
          pause();
          harness.apply(alice, [race.alice(alice)]);
          harness.apply(bob, [race.bob(bob)]);
          resume();
          const carol = await harness.join(alice, 'carol');
          const expectAll = (table: string[][]) => {
            for (const peer of [bob, carol]) harness.expectConverged(alice, peer);
            for (const peer of [alice, bob, carol]) expect(cellsOf(rootOf(peer))).toEqual(table);
          };
          expectAll(race.merged);
          const ops = decisionOps(bob, action);
          if (ops.length) harness.apply(bob, ops);
          expectAll(action === 'accept' ? race.accepted : race.rejected);
          expect(revisionItemsOf(carol.store.bodyStore().part)).toEqual([]);
        });

    test('undo and redo take one participant’s suggestion and leave the other’s', async () => {
      const harness = harnessWith(ids);
      const { alice, bob, pause, resume } = await harness.pair(TABLE);
      pause();
      harness.apply(alice, [deleteColumn(alice, 1)]);
      harness.apply(bob, [deleteColumn(bob, 1)]);
      resume();
      const expectBoth = (table: string[][]) => {
        harness.expectConverged(alice, bob);
        expect(cellsOf(rootOf(alice))).toEqual(table);
      };
      const once = [
        ['a1', '-b1', 'c1'],
        ['a2', '-b2', 'c2'],
      ];
      expect(alice.room.session.undo()).toBe(true);
      expectBoth(once);
      expect(revisionItemsOf(alice.store.bodyStore().part).map((item) => item.author)).toEqual([
        'bob',
      ]);
      expect(bob.room.session.undo()).toBe(true);
      expectBoth(START);
      expect(bob.room.session.redo()).toBe(true);
      expectBoth(once);
      expect(alice.room.session.redo()).toBe(true);
      expectBoth([
        ['a1', '--b1', 'c1'],
        ['a2', '--b2', 'c2'],
      ]);
    });
  });
}

describe('two editors that suggest columns', () => {
  function mount(options: Parameters<typeof createDocxEditor>[0]): Editor {
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({ ...options, container });
    cleanups.unshift(() => {
      editor.destroy();
      container.remove();
    });
    return editor;
  }

  function caretIn(editor: Editor, text: string) {
    const session = editor.surface!.session;
    const id = session.paragraphIds()[session.bodyText().split('\n').indexOf(text)]!;
    const position = { paragraphId: id, offset: text.length };
    editor.surface!.setSelection({ anchor: position, head: position });
  }

  const revisionCount = (editor: Editor) =>
    revisionItemsOf(editor.surface!.session.currentPackage().parts.get('/word/document.xml')!)
      .length;

  async function editors(ids: Readonly<Record<string, number>> = ORDERS[0].ids, table = TABLE) {
    const pair = await harnessWith(ids, true).pair(table);
    const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
      peer.detach();
      const editor = mount({
        document: peer.room.document,
        author: peer.room.session.identity.name!,
        modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
      });
      editor.surface!.setEditingMode('suggest');
      return editor;
    }) as [Editor, Editor];
    const flush = () => {
      pair.alice.room.session.flushPendingJournals();
      pair.bob.room.session.flushPendingJournals();
    };
    const expectBoth = (table: string[][]) => {
      flush();
      const packages = [alice, bob].map((editor) => editor.surface!.session.currentPackage());
      expect(packageFingerprint(packages[0]!)).toBe(packageFingerprint(packages[1]!));
      const main = packages[1]!.parts.get(packages[1]!.mainDocumentPart)!;
      expect(cellsOf(main.root)).toEqual(table);
    };
    return { pair, alice, bob, flush, expectBoth };
  }

  test('a deleted column stays for a peer who types in it, and undo restores it', async () => {
    const { pair, alice, bob, flush, expectBoth } = await editors();
    pair.pause();
    caretIn(alice, 'b1');
    expect(alice.exec({ type: 'deleteColumn' })).toEqual({ ok: true, changed: true });
    caretIn(bob, 'b2');
    bob.surface!.type('!');
    flush();
    pair.resume();
    expectBoth([
      ['a1', '-b1', 'c1'],
      ['a2', '-b2!', 'c2'],
    ]);
    // The peer keeps its caret in the column and goes on typing there.
    bob.surface!.type('?');
    expectBoth([
      ['a1', '-b1', 'c1'],
      ['a2', '-b2!?', 'c2'],
    ]);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expectBoth([
      ['a1', 'b1', 'c1'],
      ['a2', 'b2!?', 'c2'],
    ]);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expectBoth([
      ['a1', '-b1', 'c1'],
      ['a2', '-b2!?', 'c2'],
    ]);
  });

  for (const [kind, shown, undone, accepted] of [
    ['insertColumn', ['', '', '+text', ''], ['', '', ''], ['', '', 'text', '']],
    ['deleteColumn', ['', '-text', ''], ['', 'text', ''], ['', '']],
  ] as const) {
    test(`undo of ${kind} reaches a row that a peer added through it, and redo returns`, async () => {
      const { alice, bob, flush, expectBoth } = await editors();
      const insertion = kind === 'insertColumn';
      const around = (row: readonly string[], pending: boolean) => {
        const beside = (n: number) =>
          insertion
            ? [`a${n}`, `b${n}`, ...(pending ? ['+'] : []), `c${n}`]
            : [`a${n}`, `${pending ? '-' : ''}b${n}`, `c${n}`];
        return [beside(1), [...row], beside(2)];
      };
      caretIn(alice, 'b1');
      expect(alice.exec(insertion ? { type: kind, where: 'right' } : { type: kind }).ok).toBe(true);
      flush();
      bob.surface!.setEditingMode('edit');
      caretIn(bob, 'a1');
      expect(bob.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
      flush();
      const main = bob.surface!.session.currentPackage().parts.get('/word/document.xml')!;
      const added = named(named(main.root, 'tr')[1]!, 'tc')[shown.findIndex((text) => text)]!;
      const start = { paragraphId: named(added, 'p')[0]!.id, offset: 0 };
      bob.surface!.setSelection({ anchor: start, head: start });
      bob.surface!.type('text');
      expectBoth(around(shown, true));

      for (let round = 0; round < 2; round += 1) {
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        expectBoth(around(undone, false));
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        expectBoth(around(shown, true));
      }
      expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
      flush();
      expect(
        cellsOf(alice.surface!.session.currentPackage().parts.get('/word/document.xml')!.root)[1]
      ).toEqual([...accepted]);
    });
  }

  // The author's undo and a peer's own undo steps cross. The later row follows the column:
  // it keeps no mark that the column does not have, and a cell that stays keeps its text.
  type Command = 'undo' | 'redo' | 'acceptAllRevisions' | 'rejectAllRevisions' | 'deleteRow';
  type Step = readonly ['alice' | 'bob', Command];
  const SEQUENCES: readonly {
    readonly name: string;
    readonly typed: boolean;
    readonly steps: readonly Step[];
    /** The mark of the column in the first row, then the later row, by kind. */
    readonly deletion: readonly [mark: string, row: readonly string[]];
    readonly insertion?: readonly [cell: string | null, row: readonly string[]];
    /** The later row after the author's redo returns the inserted column. */
    readonly redone?: readonly string[];
  }[] = [
    {
      name: 'a peer rejects it and undoes that, then the author undoes it',
      typed: true,
      steps: [
        ['bob', 'rejectAllRevisions'],
        ['bob', 'undo'],
        ['alice', 'undo'],
      ],
      deletion: ['-', ['', '-text', '']],
      insertion: [null, ['', '', '']],
      redone: ['', '', '+text', ''],
    },
    {
      name: 'a peer rejects it, the author undoes it, then the peer undoes the rejection',
      typed: true,
      steps: [
        ['bob', 'rejectAllRevisions'],
        ['alice', 'undo'],
        ['bob', 'undo'],
      ],
      deletion: ['-', ['', '-text', '']],
      insertion: [null, ['', '', '']],
      redone: ['', '', '+text', ''],
    },
    {
      name: 'a peer accepts it, the author undoes it, then the peer undoes the acceptance',
      typed: true,
      steps: [
        ['bob', 'acceptAllRevisions'],
        ['alice', 'undo'],
        ['bob', 'undo'],
      ],
      deletion: ['', ['', 'text', '']],
    },
    {
      name: 'a peer deletes the row, the author undoes the column, and the row returns',
      typed: true,
      steps: [
        ['bob', 'deleteRow'],
        ['alice', 'undo'],
        ['bob', 'undo'],
      ],
      deletion: ['', ['', 'text', '']],
      insertion: [null, ['', '', '']],
    },
    {
      name: 'the row is undone, the author undoes the column, and the row is redone',
      typed: false,
      steps: [
        ['bob', 'undo'],
        ['alice', 'undo'],
        ['bob', 'redo'],
      ],
      deletion: ['', ['', '', '']],
      insertion: [null, ['', '', '']],
    },
    {
      name: 'the row is undone and redone while the column is pending',
      typed: false,
      steps: [
        ['bob', 'undo'],
        ['bob', 'redo'],
      ],
      deletion: ['-', ['', '-', '']],
      insertion: ['+', ['', '', '+', '']],
    },
    {
      name: 'the author rejects it, then undoes the rejection and the column',
      typed: true,
      steps: [
        ['alice', 'rejectAllRevisions'],
        ['alice', 'undo'],
        ['alice', 'undo'],
      ],
      deletion: ['', ['', 'text', '']],
      insertion: [null, ['', '', '']],
    },
  ];
  const TABLES = [
    { cells: 'cells', document: TABLE },
    { cells: 'cells without properties', document: BARE_TABLE },
  ];
  const CASES = ORDERS.flatMap((order) => TABLES.map((table) => ({ ...order, ...table })));
  for (const { label, ids, cells, document } of CASES)
    for (const kind of ['insertColumn', 'deleteColumn'] as const)
      for (const { name, typed, steps, insertion, deletion, redone } of SEQUENCES) {
        const expected = kind === 'insertColumn' ? insertion : deletion;
        if (!expected) continue;
        test(`${kind} of ${cells}, when ${label}: ${name}`, async () => {
          const { alice, bob, flush, expectBoth } = await editors(ids, document);
          const inserts = kind === 'insertColumn';
          caretIn(alice, 'b1');
          expect(alice.exec(inserts ? { type: kind, where: 'right' } : { type: kind }).ok).toBe(
            true
          );
          flush();
          bob.surface!.setEditingMode('edit');
          caretIn(bob, 'a1');
          expect(bob.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
          const main = bob.surface!.session.currentPackage().parts.get('/word/document.xml')!;
          const added = named(named(main.root, 'tr')[1]!, 'tc')[inserts ? 2 : 1]!;
          const start = { paragraphId: named(added, 'p')[0]!.id, offset: 0 };
          if (typed) {
            bob.surface!.setSelection({ anchor: start, head: start });
            bob.surface!.type('text');
          }
          flush();
          for (const [who, command] of steps) {
            expect((who === 'alice' ? alice : bob).exec({ type: command }).ok).toBe(true);
            flush();
          }
          const [mark, row] = expected;
          const beside = (n: number) =>
            inserts
              ? [`a${n}`, `b${n}`, ...(mark === null ? [] : [mark]), `c${n}`]
              : [`a${n}`, `${mark}b${n}`, `c${n}`];
          expectBoth([beside(1), [...row], beside(2)]);
          if (inserts && redone) {
            const pending = (n: number) => [`a${n}`, `b${n}`, '+', `c${n}`];
            expect(alice.exec({ type: 'redo' }).ok).toBe(true);
            flush();
            expectBoth([pending(1), [...redone], pending(2)]);
          }
          // One decision still reaches every row.
          if (revisionCount(bob) > 0) {
            expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
          }
          flush();
          const table = cellsOf(
            alice.surface!.session.currentPackage().parts.get('/word/document.xml')!.root
          );
          expect(new Set(table.map((cells) => cells.length)).size).toBe(1);
        });
      }

  for (const { cells, document } of TABLES) {
    const color = { kind: 'hex', value: 'FF0000' } as const;
    const pending = [
      ['a1', '-b1', 'c1'],
      ['a2', '-b2', 'c2'],
    ];

    /** A peer fills one cell, then the author suggests to delete the column of that cell. */
    async function filledColumn() {
      const pair = await editors(ORDERS[0].ids, document);
      const { alice, bob, flush, expectBoth } = pair;
      const fills = () => {
        flush();
        const main = alice.surface!.session.currentPackage().parts.get('/word/document.xml')!;
        return named(main.root, 'shd').length;
      };
      bob.surface!.setEditingMode('edit');
      caretIn(bob, 'b1');
      expect(bob.exec({ type: 'setCellFill', color }).ok).toBe(true);
      expect(fills()).toBe(1);
      caretIn(alice, 'b1');
      expect(alice.exec({ type: 'deleteColumn' }).ok).toBe(true);
      expectBoth(pending);
      return { ...pair, fills };
    }

    test(`undo of a cell fill keeps the column suggested over it, on ${cells}`, async () => {
      const { alice, bob, expectBoth, fills } = await filledColumn();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expect(fills()).toBe(0);
      expectBoth(pending);
      expect(bob.exec({ type: 'redo' }).ok).toBe(true);
      expect(fills()).toBe(1);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expect(fills()).toBe(1);
      expectBoth(START);
    });

    test(`a rejected column returns whole after undo of a cell fill, on ${cells}`, async () => {
      const { alice, bob, expectBoth, fills } = await filledColumn();
      expect(alice.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
      expectBoth(START);
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      expect(fills()).toBe(0);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expectBoth(pending);
    });
  }

  test('undo of a row height keeps the row deletion suggested over it', async () => {
    const { alice, bob, expectBoth } = await editors();
    const rootOf = (editor: typeof bob) =>
      editor.surface!.session.currentPackage().parts.get('/word/document.xml')!.root;
    const height = {
      op: 'setTableRowHeight',
      tableId: named(rootOf(bob), 'tbl')[0]!.id,
      rowId: named(rootOf(bob), 'tr')[0]!.id,
      heightTwips: 900,
    } as const;
    expect(bob.surface!.session.applyTreeOps([height]).committed).toBe(true);
    expectBoth(START);
    caretIn(alice, 'a1');
    expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
    expect(revisionCount(alice)).toBe(1);
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    expectBoth([['[-]a1', 'b1', 'c1'], START[1]!]);
    expect(revisionCount(alice)).toBe(1);
    expect(alice.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    expectBoth([START[1]!]);
  });

  for (const kind of ['insertColumn', 'deleteColumn'] as const)
    test(`${kind}: a redone row follows the rows of the table, not a deleted one`, async () => {
      const { alice, bob, flush, expectBoth } = await editors();
      caretIn(alice, 'b1');
      const column =
        kind === 'insertColumn' ? ({ type: kind, where: 'right' } as const) : { type: kind };
      expect(alice.exec(column).ok).toBe(true);
      flush();
      bob.surface!.setEditingMode('edit');
      caretIn(bob, 'a1');
      expect(bob.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      flush();
      // The deleted row keeps its mark: the rejection does not reach it.
      alice.surface!.setEditingMode('edit');
      caretIn(alice, 'a2');
      expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
      expect(alice.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
      flush();
      expect(bob.exec({ type: 'redo' }).ok).toBe(true);
      expectBoth([
        ['a1', 'b1', 'c1'],
        ['', '', ''],
      ]);
    });

  test('undo of a row added through a suggested column leaves the column pending', async () => {
    const { alice, bob, flush, expectBoth } = await editors();
    caretIn(alice, 'b1');
    expect(alice.exec({ type: 'deleteColumn' }).ok).toBe(true);
    flush();
    bob.surface!.setEditingMode('edit');
    caretIn(bob, 'a1');
    expect(bob.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
    for (const command of ['undo', 'redo'] as const) {
      expect(bob.exec({ type: command }).ok).toBe(true);
      expectBoth([
        ['a1', '-b1', 'c1'],
        ...(command === 'redo' ? [['', '-', '']] : []),
        ['a2', '-b2', 'c2'],
      ]);
    }
  });

  test('a peer fills a suggested column, accepts it, and saves the same document', async () => {
    const { alice, bob, expectBoth } = await editors();
    caretIn(alice, 'b1');
    expect(alice.exec({ type: 'insertColumn', where: 'right' })).toEqual({
      ok: true,
      changed: true,
    });
    expectBoth([
      ['a1', 'b1', '+', 'c1'],
      ['a2', 'b2', '+', 'c2'],
    ]);
    caretIn(bob, '');
    bob.surface!.type('new');
    expectBoth([
      ['a1', 'b1', '+new', 'c1'],
      ['a2', 'b2', '+', 'c2'],
    ]);
    const reopened = mount({ document: new Uint8Array(await bob.save()) });
    expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
      saveReopenDigest(alice.surface!.session.currentPackage())
    );
    expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    expectBoth([
      ['a1', 'b1', 'new', 'c1'],
      ['a2', 'b2', '', 'c2'],
    ]);
    expect(
      revisionItemsOf(alice.surface!.session.currentPackage().parts.get('/word/document.xml')!)
    ).toEqual([]);
  });
});
