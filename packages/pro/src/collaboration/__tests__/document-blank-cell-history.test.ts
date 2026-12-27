/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { readOoxmlPackage, type OoxmlNode, type TreeDocOp } from '@docx-editor.dev/core/store';
import { readCollaborationDocument } from '../document-session.ts';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const room = createPeerHarness(
  'cell-merge-history',
  { offlineEditing: true },
  {
    alice: 100,
    bob: 200,
    late: 300,
  }
);
afterEach(() => room.cleanup());

// ECMA-376 Part 1. The first two w:tc (CT_Tc, §17.4.65) share one w:tr
// (CT_Row, §17.4.78). Redo restores the w:gridSpan (CT_DecimalNumber,
// §17.4.17). A nested w:tbl (CT_Tbl, §17.4.37) has its own w:tblGrid
// (CT_TblGrid, §17.4.48) and w:gridCol (CT_TblGridCol, §17.4.16).
const tc = (body: string) => '<w:tc>' + body + '</w:tc>';
const blank = '<w:p/>';
const run = (text: string) => '<w:r><w:t>' + text + '</w:t></w:r>';
const p = (text: string) => '<w:p>' + run(text) + '</w:p>';

function table(...cells: string[]) {
  return (
    '<w:tbl><w:tblPr/><w:tblGrid>' +
    '<w:gridCol w:w="2000"/>'.repeat(cells.length) +
    '</w:tblGrid><w:tr>' +
    cells.map(tc).join('') +
    '</w:tr></w:tbl>'
  );
}

function pair(content: string) {
  return room.pair(zipDocument(table(p('a'), content, p('c')) + p('Tail')));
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

// Plain text hides a missing tab or bookmark. Check their positions between
// the w:t (CT_Text, §17.3.3.31) elements of each w:r (CT_R, §17.3.2.25)
// in each w:p (CT_P, §17.3.1.22). Check both ends of the bookmark by ID.
function contents(root: OoxmlNode): readonly string[] {
  const result: string[] = [];
  walk(root, (node) => {
    if (node.kind === 'textValue') {
      result.push(node.value);
      return;
    }
    const tag = node.localName;
    if (tag === 'bookmarkStart' || tag === 'bookmarkEnd' || tag === 'gridSpan') {
      const attr = tag === 'gridSpan' ? 'val' : 'id';
      result.push(tag + '=' + node.attributes.find((a) => a.localName === attr)?.value);
      if (tag === 'bookmarkStart') {
        result.push('name=' + node.attributes.find((a) => a.localName === 'name')?.value);
      }
    } else if (['tbl', 'tc', 'p', 'br', 'tab'].includes(tag)) result.push(tag);
  });
  return result;
}

const merged = ['tbl', 'tc', 'gridSpan=2', 'p', 'a', 'tc', 'p', 'c', 'p', 'Tail'];
const restored = (...cell: string[]) => [
  'tbl',
  'tc',
  'p',
  'a',
  'tc',
  ...cell,
  'tc',
  'p',
  'c',
  'p',
  'Tail',
];

async function checkViews(alice: Peer, bob: Peer, expected: readonly string[]) {
  const fresh = await room.joinDetached(bob, 'late');
  for (const peer of [alice, bob, fresh]) {
    expect(contents(peer.store.bodyStore().part.root)).toEqual(expected);
    const saved = readOoxmlPackage(await readCollaborationDocument(peer.ydoc));
    if (!saved.ok) throw new Error('Could not reopen the room export');
    const main = saved.package.parts.get(saved.package.mainDocumentPart)!;
    expect(contents(main.root)).toEqual(expected);
  }
  room.leave(fresh);
  room.expectConverged(alice, bob);
}

async function repeatMerge(alice: Peer, bob: Peer, expected: readonly string[]) {
  const history = alice.room.session;
  await checkViews(alice, bob, expected);
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(history.canRedo()).toBe(true);
    expect(history.redo()).toBe(true);
    await checkViews(alice, bob, merged);
    expect(history.undo()).toBe(true);
    await checkViews(alice, bob, expected);
  }
}

// w:tab (CT_Empty, §17.3.3.32) and w:br (CT_Br, §17.3.3.1) each take one position.
for (const [mark, name] of [
  ['tab', 'tab'],
  ['br', 'line break'],
] as const) {
  for (const offline of [false, true]) {
    test('redo after a peer restores a ' + name + (offline ? ' offline' : ' online'), async () => {
      const middle = '<w:p><w:r><w:t>x</w:t><w:' + mark + '/><w:t>y</w:t></w:r></w:p>';
      const { alice, bob, pause, resume } = await pair(middle);
      const history = alice.room.session;
      const aliceId = room.paragraphIdAt(alice, 1);
      const bobId = room.paragraphIdAt(bob, 1);
      if (offline) pause();
      const group = history.beginUndoGroup();
      room.apply(alice, [{ op: 'deleteText', paragraphId: aliceId, start: 0, end: 3 }]);
      room.apply(alice, [merge(alice)]);
      group.end();
      expect(contents(alice.store.bodyStore().part.root)).toEqual(merged);
      if (!offline) expect(history.undo()).toBe(true);
      room.apply(bob, [{ op: 'deleteText', paragraphId: bobId, start: 1, end: 2 }]);
      expect(contents(bob.store.bodyStore().part.root)).not.toContain(mark);
      expect(nodeText(nodes(bob, 'tc')[1]!)).toBe('xy');
      expect(bob.room.session.undo()).toBe(true);
      expect(contents(bob.store.bodyStore().part.root)).toEqual(restored('p', 'x', mark, 'y'));
      if (offline) {
        resume();
        expect(history.undo()).toBe(true);
      }
      await repeatMerge(alice, bob, restored('p', 'x', mark, 'y'));
    });
  }
}

// The w:bookmarkStart (CT_Bookmark, §17.13.6.2) and
// w:bookmarkEnd (CT_MarkupRange, §17.13.6.1) belong to the removed block.
for (const nested of [false, true]) {
  const kind = nested ? 'nested table' : 'paragraph';
  for (const empty of [false, true]) {
    const content = empty ? 'only a bookmark' : 'a bookmark around text and a tab';
    test(`redo after removing a ${kind} with ${content}`, async () => {
      const block =
        '<w:p><w:bookmarkStart w:id="5" w:name="place"/>' +
        (empty ? '' : run('x') + '<w:r><w:tab/></w:r>') +
        '<w:bookmarkEnd w:id="5"/></w:p>';
      const { alice, bob } = await pair((nested ? table(block) : block) + blank);
      const blockId = nodes(alice, nested ? 'tbl' : 'p')[1]!.id;
      const history = alice.room.session;
      const group = history.beginUndoGroup();
      room.apply(alice, [{ op: 'deleteBlock', blockId }]);
      room.apply(alice, [merge(alice)]);
      group.end();
      await checkViews(alice, bob, merged);
      expect(history.undo()).toBe(true);
      await repeatMerge(
        alice,
        bob,
        restored(
          ...(nested ? ['tbl', 'tc'] : []),
          'p',
          'bookmarkStart=5',
          'name=place',
          ...(empty ? [] : ['x', 'tab']),
          'bookmarkEnd=5',
          'p'
        )
      );
    });
  }
}
