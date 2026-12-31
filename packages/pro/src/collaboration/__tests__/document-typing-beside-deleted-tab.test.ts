/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// A participant types in a paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22) beside a tab
// (`w:tab`, §17.3.3.32) that another participant deletes before or after joining the paragraph
// to the one before it. A join moves a tab and leaves the same trace as a deletion, so a
// moved tab names the one it was. The typed text stays on its side of the tabs that remain.

import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlElement,
  type OoxmlPackage,
} from '@docx-editor.dev/core/store';
import {
  BODY,
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  setSystemTime();
});

/** Move past the undo capture window, so the next edit is its own undo step. */
const newUndoStep = (): void => {
  setSystemTime(new Date(Date.now() + 2_000));
};

const ORDERS = [
  { label: 'ascending client IDs', ids: { alice: 10, bob: 20, carol: 30 } },
  { label: 'descending client IDs', ids: { alice: 30, bob: 20, carol: 10 } },
  {
    label: 'the joining participant has the lowest client ID',
    ids: { alice: 20, bob: 10, carol: 30 },
  },
] as const;

/** A paragraph from a line such as `x>Two`, where `>` is a tab. */
const paragraphXml = (line: string): string =>
  `<w:p>${[...line.matchAll(/>|[^>]+/g)]
    .map(([part]) => `<w:r>${part === '>' ? '<w:tab/>' : `<w:t>${part}</w:t>`}</w:r>`)
    .join('')}</w:p>`;

const paragraphsOf = (pkg: OoxmlPackage): OoxmlElement[] => {
  const found: OoxmlElement[] = [];
  walk(pkg.parts.get('/word/document.xml')!.root, (node) => {
    if (node.kind !== 'textValue' && node.localName === 'p') found.push(node);
  });
  return found;
};

const linesOf = (pkg: OoxmlPackage): string[] =>
  paragraphsOf(pkg).map((paragraph) => {
    let line = '';
    walk(paragraph, (node) => {
      if (node.kind === 'textValue') return;
      if (node.localName === 't') line += nodeText(node);
      else if (node.localName === 'tab') line += '>';
    });
    return line;
  });

async function openRoom(ids: Readonly<Record<string, number>>, lines: readonly string[]) {
  const harness = createPeerHarness('typing-beside-deleted-tab', { offlineEditing: true }, ids);
  cleanups.push(harness.cleanup);
  const pair = await harness.pair(zipDocument(`${lines.map(paragraphXml).join('')}<w:sectPr/>`));
  const idAt = (peer: Peer, index: number) => paragraphsOf(harness.packageOf(peer))[index]!.id;
  return {
    ...pair,
    harness,
    type: (peer: Peer, index: number, offset: number, value: string) =>
      harness.apply(
        peer,
        [{ op: 'insertText', paragraphId: idAt(peer, index), offset, text: value }],
        BODY
      ),
    remove: (peer: Peer, index: number, start: number, end: number) =>
      harness.apply(peer, [{ op: 'deleteText', paragraphId: idAt(peer, index), start, end }], BODY),
    join: (peer: Peer, index: number) =>
      harness.apply(
        peer,
        [{ op: 'joinParagraphs', firstId: idAt(peer, index), secondId: idAt(peer, index + 1) }],
        BODY
      ),
    split: (peer: Peer, index: number, offset: number) =>
      harness.apply(peer, [{ op: 'splitParagraph', paragraphId: idAt(peer, index), offset }], BODY),
    bold: (peer: Peer, index: number, start: number, end: number, on: boolean) =>
      harness.apply(
        peer,
        [
          {
            op: 'setRunProperties',
            paragraphId: idAt(peer, index),
            start,
            end,
            properties: on ? [{ localName: 'b' }] : [],
          },
        ],
        BODY
      ),
    expectLines: (expected: readonly string[], ...others: Peer[]): void => {
      for (const peer of [pair.alice, pair.bob, ...others]) {
        expect(peer.room.session.status()).toBe('ready');
        harness.expectConverged(pair.alice, peer);
        expect(linesOf(harness.packageOf(peer))).toEqual([...expected]);
        const reopened = readOoxmlPackage(writeOoxmlPackage(harness.packageOf(peer)));
        if (!reopened.ok) throw new Error(reopened.reason);
        expect(linesOf(reopened.package)).toEqual([...expected]);
      }
    },
  };
}

for (const { label, ids } of ORDERS) {
  describe(`typing beside a tab another participant deletes: ${label}`, () => {
    // Alice types `Q` at `at`. Bob deletes `from` to `to` in the second paragraph and joins it.
    test.each([
      { second: 'x>>Two', at: 2, from: 1, to: 2, joined: 'OnexQ>Two' },
      { second: 'a>b>c', at: 3, from: 1, to: 3, joined: 'OneaQ>c' },
      { second: 'ab>>', at: 3, from: 2, to: 3, joined: 'OneabQ>' },
      { second: '>>Two', at: 1, from: 1, to: 2, joined: 'One>QTwo' },
      { second: 'x>>Two', at: 2, from: 2, to: 3, joined: 'Onex>QTwo' },
    ])('$second typed at $at, $from to $to deleted', async (content) => {
      const { second, at, from, to, joined } = content;
      for (const joinFirst of [false, true]) {
        const room = await openRoom(ids, ['One', second, 'end']);
        const { alice, bob, type, join, remove, expectLines } = room;
        room.pause();
        type(alice, 1, at, 'Q');
        if (joinFirst) join(bob, 0);
        if (joinFirst) remove(bob, 0, from + 3, to + 3);
        else remove(bob, 1, from, to);
        if (!joinFirst) join(bob, 0);
        room.resume();
        expectLines([joined, 'end'], await room.harness.join(bob, 'carol'));
        alice.room.session.undo();
        expectLines([joined.replace('Q', ''), 'end']);
        alice.room.session.redo();
        expectLines([joined, 'end']);
        // The next edit writes the paragraph again.
        type(bob, 0, 0, 'z');
        expectLines([`z${joined}`, 'end'], await room.harness.join(alice, 'dave'));
      }
    });

    test('undoing the deletion and the join puts the tab back', async () => {
      const room = await openRoom(ids, ['One', 'x>>Two', 'end']);
      const { alice, bob, type, join, remove, expectLines } = room;
      room.pause();
      type(alice, 1, 2, 'Q');
      remove(bob, 1, 1, 2);
      join(bob, 0);
      room.resume();
      expectLines(['OnexQ>Two', 'end']);
      bob.room.session.undo();
      expectLines(['One', 'x>Q>Two', 'end'], await room.harness.join(bob, 'carol'));
    });

    // Formatting puts markers in the text, which an edit can remove. None counts as a tab.
    // Bob makes `from` to `to` bold, and with `off` plain again, before both edit at once.
    test.each([
      { second: 'Name>12', from: 0, to: 7, off: true, at: 4, joined: 'OneNameQ>12' },
      { second: 'Name>12', from: 4, to: 5, off: true, at: 4, joined: 'OneNameQ>12' },
      { second: 'Name>12', from: 4, to: 5, off: true, at: 5, joined: 'OneName>Q12' },
      { second: 'x>>Two', from: 0, to: 6, off: true, at: 1, joined: 'OnexQ>>Two' },
      { second: 'x>>Two', from: 0, to: 6, off: true, at: 2, joined: 'Onex>Q>Two' },
      { second: '>Two', from: 1, to: 2, off: false, at: 1, joined: 'One>QTwo' },
    ])('$second typed at $at, $from to $to bold (off: $off)', async (content) => {
      const { second, from, to, off, at, joined } = content;
      const room = await openRoom(ids, ['One', second, 'end']);
      const { alice, bob, type, join, bold, expectLines } = room;
      bold(bob, 1, from, to, true);
      if (off) bold(bob, 1, from, to, false);
      room.pause();
      type(alice, 1, at, 'Q');
      join(bob, 0);
      room.resume();
      expectLines([joined, 'end'], await room.harness.join(bob, 'carol'));
    });

    test('typing between tabs that a split and a join moved before', async () => {
      const room = await openRoom(ids, ['One', 'x>>Two', 'end']);
      const { alice, bob, type, join, split, expectLines } = room;
      split(bob, 1, 1);
      join(bob, 1);
      expectLines(['One', 'x>>Two', 'end']);
      room.pause();
      type(alice, 1, 2, 'Q');
      join(bob, 0);
      room.resume();
      expectLines(['Onex>Q>Two', 'end'], await room.harness.join(bob, 'carol'));
    });

    test('typing before a tab where the other participant typed and deleted a letter', async () => {
      const room = await openRoom(ids, ['One', '>Two', 'end']);
      const { alice, bob, type, join, remove, expectLines } = room;
      room.pause();
      type(alice, 1, 0, 'Q');
      join(bob, 0);
      type(bob, 0, 4, 'R');
      remove(bob, 0, 4, 5);
      room.resume();
      expectLines(['OneQ>Two', 'end'], await room.harness.join(bob, 'carol'));
    });

    test('an undone letter beside joins of three paragraphs that start with tabs', async () => {
      const room = await openRoom(ids, ['>abcf', '>gh', 'ijkl', 'end']);
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      join(alice, 1);
      alice.room.session.undo();
      join(alice, 0);
      type(bob, 0, 4, 'A');
      bob.room.session.undo();
      join(bob, 1);
      room.resume();
      expectLines(['>abcf>ghijkl', 'end'], await room.harness.join(bob, 'carol'));
    });

    // The undo removes the letter and its formatting marks. Neither counts as a moved tab.
    test('typing where another letter was undone', async () => {
      const room = await openRoom(ids, ['One', 'x>>Two', 'end']);
      const { alice, bob, type, join, expectLines } = room;
      type(alice, 1, 2, 'Q');
      expectLines(['One', 'x>Q>Two', 'end']);
      alice.room.session.undo();
      room.pause();
      type(alice, 1, 2, 'R');
      join(bob, 0);
      room.resume();
      expectLines(['Onex>R>Two', 'end'], await room.harness.join(bob, 'carol'));
    });

    // Alice splits `0` from `efgh` while Bob joins and splits the same text. So the paragraph in
    // front of `0e` holds only text from splits, and `0e` then joins behind it. With `undone`, a
    // first join is undone, which leaves deleted copies that replicas collect at different times.
    test.each([
      { undone: false, at: 1, joined: 'fgh0Ze' },
      { undone: false, at: 2, joined: 'fgh0eZ' },
      { undone: true, at: 1, joined: 'fgh0Ze' },
      { undone: true, at: 0, joined: 'fghZ0e' },
    ])('typing at $at in a paragraph joined to split text, undone: $undone', async (content) => {
      for (const aliceJoins of [true, false]) {
        const room = await openRoom(ids, ['abcd', 'efgh', 'end']);
        const { alice, bob, type, join, split, expectLines } = room;
        const [joiner, typist] = aliceJoins ? [alice, bob] : [bob, alice];
        room.pause();
        type(alice, 1, 0, '0');
        split(alice, 1, 1);
        join(bob, 0);
        split(bob, 0, 5);
        room.resume();
        expectLines(['abcd', 'fgh', '0e', 'end']);
        if (content.undone) {
          newUndoStep();
          join(joiner, 1);
          expect(joiner.room.session.undo()).toBe(true);
          expectLines(['abcd', 'fgh', '0e', 'end']);
        }
        room.pause();
        join(joiner, 1);
        type(typist, 2, content.at, 'Z');
        room.resume();
        expectLines(['abcd', content.joined, 'end'], await room.harness.join(bob, 'carol'));
      }
    });

    // Two joins leave one tab in two paragraphs. The next edits must not delete both of them.
    test('a tab stays when three participants join neighboring paragraphs', async () => {
      const room = await openRoom(ids, ['>One', '>>Two', '>Red>', 'end']);
      const { alice, bob, type, join, expectLines } = room;
      const carol = await room.harness.joinDetached(bob, 'carol');
      room.pause();
      const sync = (): void => {
        const docs = [alice, bob, carol].map((peer) => peer.ydoc);
        const updates = docs.map((doc) => Y.encodeStateAsUpdate(doc));
        for (const doc of docs) for (const update of updates) Y.applyUpdate(doc, update, 'sync');
      };
      join(bob, 0);
      join(bob, 0);
      join(carol, 1);
      sync();
      expectLines(['>One>>Two>Red>', 'end'], carol);
      type(bob, 0, 0, 'X');
      type(carol, 0, 0, 'Y');
      sync();
      const [start] = linesOf(room.harness.packageOf(bob));
      expect(start).toMatch(/^(XY|YX)>One>>Two>Red>$/);
      type(bob, 0, 13, 'E');
      type(alice, 0, 0, 'F');
      sync();
      expectLines([`F${start!.replace('Red', 'REed')}`, 'end'], carol);
    });
  });
}
