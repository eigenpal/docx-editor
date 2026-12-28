/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Cell fill and vertical alignment that participants suggest at the same time. Each cell of a
// changed row keeps its former properties in `w:tcPrChange` (ECMA-376 Part 1 §17.13.5.36), so two
// participants who format one row both write to all its cells. Every peer shows the same cells in
// both client-ID orders, and a rejection returns the row to its former state.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  planRevisionBatch,
  readOoxmlPart,
  revisionItemsOf,
  serializeOoxmlPart,
  reviewItemKey,
  type OoxmlElement,
  type OoxmlNode,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';

const ORDERS = [
  { label: 'alice has the lower client ID', ids: { alice: 10, bob: 20, carol: 30 } },
  { label: 'alice has the higher client ID', ids: { alice: 20, bob: 10, carol: 30 } },
] as const;

const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()));

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tableOf = (properties: string) => {
  const tc = (text: string) => `<w:tc>${properties}${p(text)}</w:tc>`;
  return (
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
    `<w:tr>${tc('a1')}${tc('b1')}</w:tr><w:tr>${tc('a2')}${tc('b2')}</w:tr></w:tbl>`
  );
};
const table = (properties: string) => zipDocument(`${tableOf(properties)}${p('After')}<w:sectPr/>`);
const SIZED = '<w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>';
const TABLE = table(SIZED);

function named(root: OoxmlNode, localName: string): OoxmlElement[] {
  if (root.kind === 'textValue') return [];
  const below = root.children.flatMap((child) => named(child, localName));
  return root.localName === localName ? [root, ...below] : below;
}
const rootOf = (peer: Peer) => peer.store.bodyStore().part.root;
const attribute = (node: OoxmlElement | undefined, name: string) =>
  node?.attributes.find((entry) => entry.localName === name)?.value;
const elements = (node: OoxmlElement | undefined, name: string): OoxmlElement[] => {
  const children: readonly OoxmlNode[] = node?.children ?? [];
  return children.filter(
    (entry): entry is OoxmlElement => entry.kind !== 'textValue' && entry.localName === name
  );
};
const child = (node: OoxmlElement | undefined, name: string) => elements(node, name)[0];
/** The width, fill and alignment that these cell properties hold, and who recorded a change. */
const summary = (tcPr: OoxmlElement | undefined): string =>
  [
    attribute(child(tcPr, 'tcW'), 'w'),
    attribute(child(tcPr, 'shd'), 'fill'),
    attribute(child(tcPr, 'vAlign'), 'val'),
  ]
    .filter((value) => value !== undefined)
    .join(' ');
const cells = (peer: Peer): Record<string, string> =>
  Object.fromEntries(
    named(rootOf(peer), 'tc').map((cell) => [
      named(cell, 'p').map(nodeText).join('|'),
      elements(cell, 'tcPr')
        .flatMap((tcPr) => [
          summary(tcPr),
          ...elements(tcPr, 'tcPrChange').map((record) => `(${summary(child(record, 'tcPr'))})`),
        ])
        .filter((value) => value !== '')
        .join(' '),
    ])
  );
/** Each cell's XML as a save writes it. */
const savedCells = (peer: Peer): string[] =>
  serializeOoxmlPart(peer.store.bodyStore().part).match(/<w:tc>.*?<\/w:tc>/g) ?? [];
/** The column widths as a save writes them, and those of each grid record (§17.13.5.33). */
const savedGrid = (peer: Peer): string[] => {
  const saved = serializeOoxmlPart(peer.store.bodyStore().part);
  const [live, ...records] = /<w:tblGrid>.*?(?=<w:tr>)/s.exec(saved)![0].split('<w:tblGridChange ');
  return [live!, ...records].map((grid) =>
    [...grid.matchAll(/<w:gridCol w:w="(\d+)"/g)].map(([, width]) => width).join(' ')
  );
};

const by = (peer: Peer) => ({
  author: peer.room.session.identity.name!,
  date: '2026-01-01T00:00:00Z',
});
const target = (peer: Peer, text: string) => ({
  tableId: named(rootOf(peer), 'tbl')[0]!.id,
  cellIds: [named(rootOf(peer), 'tc').find((cell) => nodeText(cell) === text)!.id],
  revision: by(peer),
});
const fill = (peer: Peer, text: string, hex: string): TreeDocOp => ({
  op: 'setTableCellFill',
  ...target(peer, text),
  color: { kind: 'hex', value: hex },
});
const center = (peer: Peer, text: string): TreeDocOp => ({
  op: 'setTableCellVerticalAlignment',
  ...target(peer, text),
  alignment: 'center',
});

const PLAIN = { a1: '2000', b1: '2000', a2: '2000', b2: '2000' };
const RACES: readonly {
  readonly name: string;
  readonly alice: (peer: Peer) => TreeDocOp;
  readonly bob: (peer: Peer) => TreeDocOp;
  readonly accepted: Record<string, string>;
}[] = [
  {
    name: 'fills in two rows',
    alice: (peer) => fill(peer, 'a1', 'FF0000'),
    bob: (peer) => fill(peer, 'b2', '00FF00'),
    accepted: { ...PLAIN, a1: '2000 FF0000', b2: '2000 00FF00' },
  },
  {
    name: 'fills in two cells of one row',
    alice: (peer) => fill(peer, 'a1', 'FF0000'),
    bob: (peer) => fill(peer, 'b1', '00FF00'),
    accepted: { ...PLAIN, a1: '2000 FF0000', b1: '2000 00FF00' },
  },
  {
    name: 'two alignments of one cell and its neighbour',
    alice: (peer) => center(peer, 'a1'),
    bob: (peer) => center(peer, 'b1'),
    accepted: { ...PLAIN, a1: '2000 center', b1: '2000 center' },
  },
  {
    name: 'a fill and an alignment of one cell',
    alice: (peer) => fill(peer, 'a1', 'FF0000'),
    bob: (peer) => center(peer, 'a1'),
    accepted: { ...PLAIN, a1: '2000 FF0000 center' },
  },
];

/** Both participants write while apart, then their updates cross. */
async function merged(
  ids: (typeof ORDERS)[number]['ids'],
  race: Pick<(typeof RACES)[number], 'alice' | 'bob'>,
  document = TABLE
) {
  const harness = createPeerHarness('suggested-cell-format', {}, ids);
  cleanups.push(harness.cleanup);
  const { alice, bob, pause, resume } = await harness.pair(document);
  pause();
  harness.apply(alice, [race.alice(alice)]);
  harness.apply(bob, [race.bob(bob)]);
  resume();
  harness.expectConverged(alice, bob);
  return { harness, alice, bob };
}

for (const { label, ids } of ORDERS) {
  describe(`concurrent cell format suggestions, when ${label}`, () => {
    for (const race of RACES)
      for (const action of ['accept', 'reject'] as const)
        test(`${race.name}: every peer agrees, and can ${action} them`, async () => {
          const { harness, alice, bob } = await merged(ids, race);
          const carol = await harness.join(alice, 'carol');
          const expectAll = () => {
            for (const peer of [bob, carol]) harness.expectConverged(alice, peer);
          };
          expectAll();
          // A cell holds at most one record (CT_TcPr, §17.4.69), so a save writes one.
          for (const record of savedCells(bob))
            expect(record.split('<w:tcPrChange ').length).toBeLessThan(3);
          // A save gives the grid (CT_TblGrid, §17.4.48) one record too, as no format changes it.
          expect(savedGrid(bob)).toEqual(['2000 2000', '2000 2000']);
          const plan = planRevisionBatch(bob.store.bodyStore().part, action);
          expect(plan.result.skipped).toEqual([]);
          harness.apply(bob, [...plan.ops]);
          expectAll();
          expect(cells(carol)).toEqual(action === 'accept' ? race.accepted : PLAIN);
          expect(revisionItemsOf(carol.store.bodyStore().part)).toEqual([]);
          expect(savedGrid(carol)).toEqual(['2000 2000']);
        });

    test('fills in two tables are two suggestions, and each saved grid has one record', async () => {
      const inTable =
        (at: number, hex: string) =>
        (peer: Peer): TreeDocOp => {
          const node = named(rootOf(peer), 'tbl')[at]!;
          const cellIds = [named(node, 'tc')[0]!.id];
          const color = { kind: 'hex', value: hex } as const;
          return { op: 'setTableCellFill', tableId: node.id, cellIds, color, revision: by(peer) };
        };
      const { harness, alice, bob } = await merged(
        ids,
        { alice: inTable(0, 'FF0000'), bob: inTable(1, '00FF00') },
        zipDocument(`${tableOf(SIZED)}${p('Between')}${tableOf(SIZED)}${p('After')}<w:sectPr/>`)
      );
      expect(revisionItemsOf(bob.store.bodyStore().part)).toHaveLength(2);
      const saved = serializeOoxmlPart(bob.store.bodyStore().part);
      for (const [, xml] of saved.matchAll(/<w:tbl>(.*?)<\/w:tbl>/gs))
        expect(xml!.split('<w:tblGridChange ')).toHaveLength(2);
      harness.apply(bob, [...planRevisionBatch(bob.store.bodyStore().part, 'reject').ops]);
      harness.expectConverged(alice, bob);
      expect(revisionItemsOf(alice.store.bodyStore().part)).toEqual([]);
      expect(serializeOoxmlPart(alice.store.bodyStore().part)).not.toContain('Change');
    });

    test('two formats of one row are one suggestion, decided from its card', async () => {
      const { harness, alice, bob } = await merged(ids, RACES[1]!);
      const items = revisionItemsOf(alice.store.bodyStore().part);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ readOnly: false, formattingKind: 'tcPrChange' });
      const plan = planRevisionBatch(
        alice.store.bodyStore().part,
        'reject',
        [reviewItemKey(items[0]!)],
        undefined,
        { explicit: true }
      );
      expect(plan.result.skipped).toEqual([]);
      harness.apply(alice, [...plan.ops]);
      harness.expectConverged(alice, bob);
      expect(cells(bob)).toEqual(PLAIN);
    });

    test('undo and redo take one participant’s format and leave the other’s', async () => {
      const { harness, alice, bob } = await merged(ids, RACES[1]!);
      const both = cells(alice);
      expect(alice.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(cells(bob)).toEqual({ ...PLAIN, a1: '2000 (2000)', b1: '2000 00FF00 (2000)' });
      expect(alice.room.session.redo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(cells(bob)).toEqual(both);
      expect(bob.room.session.undo()).toBe(true);
      expect(alice.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(cells(bob)).toEqual(PLAIN);
    });

    test('a later format of the row leaves one record in each cell', async () => {
      const { harness, alice, bob } = await merged(ids, RACES[1]!);
      harness.apply(alice, [center(alice, 'a1')]);
      harness.expectConverged(alice, bob);
      expect(cells(bob).a1).toBe('2000 FF0000 center (2000)');
      const plan = planRevisionBatch(bob.store.bodyStore().part, 'reject');
      expect(plan.result.skipped).toEqual([]);
      harness.apply(bob, [...plan.ops]);
      harness.expectConverged(alice, bob);
      expect(cells(alice)).toEqual(PLAIN);
    });

    for (const action of ['accept', 'reject'] as const)
      test(`cells without properties: every peer can ${action} two formats of one row`, async () => {
        const { harness, alice, bob } = await merged(ids, RACES[1]!, table(''));
        // Each participant gave each cell of the row its first `w:tcPr`. A save writes one.
        for (const saved of savedCells(alice).slice(0, 2)) {
          expect(saved.split('<w:tcPrChange ')).toHaveLength(2);
          expect(saved.split('<w:tcPr>')).toHaveLength(2);
        }
        const plan = planRevisionBatch(bob.store.bodyStore().part, action);
        expect(plan.result.skipped).toEqual([]);
        harness.apply(bob, [...plan.ops]);
        harness.expectConverged(alice, bob);
        expect(cells(alice)).toEqual(
          action === 'accept'
            ? { a1: 'FF0000', b1: '00FF00', a2: '', b2: '' }
            : { a1: '', b1: '', a2: '', b2: '' }
        );
      });

    for (const action of ['accept', 'reject'] as const)
      test(`one participant deletes the row that the other formats: ${action} all`, async () => {
        const { harness, alice, bob } = await merged(ids, {
          alice: (peer) => fill(peer, 'a1', 'FF0000'),
          bob: (peer) => ({
            op: 'deleteTableRow',
            tableId: named(rootOf(peer), 'tbl')[0]!.id,
            rowId: named(rootOf(peer), 'tr')[0]!.id,
            revision: by(peer),
          }),
        });
        const plan = planRevisionBatch(bob.store.bodyStore().part, action);
        expect(plan.result.skipped).toEqual([]);
        harness.apply(bob, [...plan.ops]);
        harness.expectConverged(alice, bob);
        expect(cells(alice)).toEqual(action === 'accept' ? { a2: '2000', b2: '2000' } : PLAIN);
      });

    test('column widths that both change under a suggested fill stay when it is rejected', async () => {
      const harness = createPeerHarness('suggested-cell-format', {}, ids);
      cleanups.push(harness.cleanup);
      const { alice, bob, pause, resume } = await harness.pair(TABLE);
      harness.apply(alice, [fill(alice, 'a1', 'FF0000')]);
      const resize = (peer: Peer, ...columnWidthsTwips: number[]) =>
        harness.apply(peer, [
          { op: 'setTableProperties', tableId: target(peer, 'a1').tableId, columnWidthsTwips },
        ]);
      pause();
      resize(alice, 1500, 2500);
      resize(bob, 1200, 2800);
      resume();
      harness.expectConverged(alice, bob);
      const live = (text: string) => cells(alice)[text]!.split(' ')[0]!;
      const widths = { a1: live('a1'), b1: live('b1'), a2: live('a2'), b2: live('b2') };
      expect(widths.a1).toBe(widths.a2);
      expect(savedGrid(alice)).toEqual(Array(2).fill(`${widths.a1} ${widths.b1}`));
      expect(cells(alice)).toMatchObject({
        a1: `${widths.a1} FF0000 (${widths.a1})`,
        b1: `${widths.b1} (${widths.b1})`,
      });
      const plan = planRevisionBatch(bob.store.bodyStore().part, 'reject');
      harness.apply(bob, [...plan.ops]);
      harness.expectConverged(alice, bob);
      expect(cells(alice)).toEqual(widths);
      expect(savedGrid(alice)).toEqual([`${widths.a1} ${widths.b1}`]);
    });

    for (const action of ['accept', 'reject'] as const)
      for (const [name, bob, grid] of [
        [
          'inserts a column',
          (peer: Peer): TreeDocOp => ({
            op: 'insertTableColumn',
            tableId: target(peer, 'a1').tableId,
            gridColumnId: named(rootOf(peer), 'gridCol')[0]!.id,
            where: 'right',
          }),
          '2000 2000 2000',
        ],
        [
          'deletes a column',
          (peer: Peer): TreeDocOp => ({
            op: 'deleteTableColumn',
            tableId: target(peer, 'a1').tableId,
            gridColumnId: named(rootOf(peer), 'gridCol')[1]!.id,
          }),
          '2000',
        ],
      ] as const)
        test(`one participant ${name} while the other formats: ${action} the format`, async () => {
          const alice = (peer: Peer) => fill(peer, 'a1', 'FF0000');
          const { harness, ...peers } = await merged(ids, { alice, bob });
          expect(savedGrid(peers.alice)).toEqual([grid, grid]);
          const plan = planRevisionBatch(peers.bob.store.bodyStore().part, action);
          expect(plan.result.skipped).toEqual([]);
          harness.apply(peers.bob, [...plan.ops]);
          harness.expectConverged(peers.alice, peers.bob);
          expect(savedGrid(peers.alice)).toEqual([grid]);
          expect(revisionItemsOf(peers.alice.store.bodyStore().part)).toEqual([]);
        });

    // Cells without properties: each participant adds a `w:tcPr` to the cell, and a save merges
    // the two. What it writes for the grid follows from the merged cell.
    for (const [name, bob, grids] of [
      [
        'an alignment',
        (peer: Peer): TreeDocOp => ({
          op: 'setTableCellVerticalAlignment',
          tableId: target(peer, 'a1').tableId,
          cellIds: target(peer, 'a1').cellIds,
          alignment: 'center',
        }),
        ['2000 2000', '2000 2000'],
      ],
      [
        'column widths',
        (peer: Peer): TreeDocOp => ({
          op: 'setTableProperties',
          tableId: target(peer, 'a1').tableId,
          columnWidthsTwips: [1500, 2500],
        }),
        ['1500 2500'],
      ],
    ] as const)
      test(`a suggested fill and direct ${name} give one saved grid in cells without properties`, async () => {
        const alice = (peer: Peer) => fill(peer, 'a1', 'FF0000');
        const { alice: peer } = await merged(ids, { alice, bob }, table(''));
        expect(elements(named(rootOf(peer), 'tc')[0], 'tcPr')).toHaveLength(2);
        expect(savedGrid(peer)).toEqual([...grids]);
        const saved = serializeOoxmlPart(peer.store.bodyStore().part);
        const again = readOoxmlPart(saved, { name: '/word/document.xml', contentType: '' });
        if (!again.ok) throw new Error(again.reason);
        expect(named(again.part.root, 'tblGridChange')).toEqual([]);
        expect(serializeOoxmlPart(again.part)).toBe(saved);
      });
  });
}
