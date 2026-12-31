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

/** The nodes a line shows: `>` is a tab, and `|` is a break (`w:br`, CT_Br, §17.3.3.1). */
const NODES: Readonly<Record<string, string>> = { '>': 'tab', '|': 'br' };

/** A paragraph from a line such as `x>Two`. */
const paragraphXml = (line: string): string =>
  `<w:p>${[...line.matchAll(/[>|]|[^>|]+/g)]
    .map(([part]) => `<w:r>${NODES[part] ? `<w:${NODES[part]}/>` : `<w:t>${part}</w:t>`}</w:r>`)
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
      else
        for (const [mark, name] of Object.entries(NODES)) if (node.localName === name) line += mark;
    });
    return line;
  });

/** Give each participant what every other one wrote. */
const syncAll = (peers: readonly Peer[]): void => {
  const docs = peers.map((peer) => peer.ydoc);
  const updates = docs.map((doc) => Y.encodeStateAsUpdate(doc));
  for (const doc of docs) for (const update of updates) Y.applyUpdate(doc, update, 'sync');
};

/** Each participant sends the others what they do not have yet, one after the other. */
const syncInTurn = (peers: readonly Peer[]): void => {
  for (let round = 0; round < 2; round += 1)
    for (const { ydoc: from } of peers)
      for (const { ydoc: to } of peers)
        if (from !== to)
          Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'sync');
};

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
    tab: (peer: Peer, index: number, offset: number) =>
      harness.apply(peer, [{ op: 'insertTab', paragraphId: idAt(peer, index), offset }], BODY),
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
      const sync = (): void => syncAll([alice, bob, carol]);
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

    // Each split moves the node. Its two copies are one node, which stays in front of `Value`.
    test.each(['Name>Value', 'Name|Value', '>Value'])(
      'two participants split %s on both sides of its node',
      async (line) => {
        const room = await openRoom(ids, ['One', line, 'end']);
        const { alice, bob, split, expectLines } = room;
        const at = line.search(/[>|]/);
        room.pause();
        split(alice, 1, at);
        split(bob, 1, at + 1);
        room.resume();
        const lines = linesOf(room.harness.packageOf(alice));
        expect(lines).toHaveLength(5);
        expect(lines.join('')).toBe(`One${line}end`);
        expectLines(lines, await room.harness.join(bob, 'carol'));
        // A participant that does not know the marks of moved nodes shows the same text.
        const marks = alice.ydoc.getMap('dx:tm');
        const ofNodes = [...marks.keys()].filter((key) => key.startsWith('n'));
        expect(ofNodes.length).toBeGreaterThan(0);
        for (const key of ofNodes) marks.delete(key);
        expectLines(lines, await room.harness.join(alice, 'dave'));
      }
    );

    // Two joins of one paragraph each write its tab. Those copies stand between the letter and
    // what it was typed after, but came at the same time, so the letter is not behind them.
    test('typing in a paragraph that two participants join twice', async () => {
      const room = await openRoom(ids, ['a', 'b', '>c', 'end']);
      const { alice, bob, type, join, expectLines } = room;
      const carol = await room.harness.joinDetached(bob, 'carol');
      room.pause();
      for (const peer of [alice, bob]) {
        join(peer, 1);
        join(peer, 0);
      }
      type(carol, 1, 1, 'Q');
      syncAll([alice, bob, carol]);
      expectLines(['abQ>c', 'end'], carol);
    });

    test.each([
      ['>cd', 'one participant joins'],
      ['>', 'one participant joins'],
      ['>cd>', 'one participant joins'],
      ['>cd', 'both participants join'],
    ])('typing in an empty paragraph before %j that %s', async (next, joined) => {
      const room = await openRoom(ids, ['ab', '', next, 'end']);
      const { alice, bob, type, join, expectLines } = room;
      const carol = await room.harness.joinDetached(bob, 'carol');
      room.pause();
      for (const peer of joined.startsWith('both') ? [alice, bob] : [alice]) {
        join(peer, 1);
        join(peer, 0);
      }
      type(carol, 1, 0, 'Q');
      syncInTurn([alice, bob, carol]);
      expectLines([`abQ${next}`, 'end'], carol, await room.harness.joinDetached(bob, 'dave'));
    });

    test('typing after an undone word in an empty paragraph', async () => {
      const room = await openRoom(ids, ['ab', '', '>cd', 'end']);
      const { alice, bob, type, join, expectLines } = room;
      const carol = await room.harness.joinDetached(bob, 'carol');
      room.pause();
      join(alice, 1);
      join(alice, 0);
      type(carol, 1, 0, 'x');
      expect(carol.room.session.undo()).toBe(true);
      type(carol, 1, 0, 'Q');
      syncInTurn([alice, bob, carol]);
      expectLines(['abQ>cd', 'end'], carol, await room.harness.joinDetached(bob, 'dave'));
    });

    test('typing after a tab of its own that others join', async () => {
      const room = await openRoom(ids, ['ab', 'c', 'end']);
      const { alice, bob, type, join, tab, expectLines } = room;
      const carol = await room.harness.joinDetached(bob, 'carol');
      const all = [alice, bob, carol];
      room.pause();
      tab(carol, 1, 1);
      syncInTurn(all);
      join(alice, 0);
      join(bob, 0);
      type(carol, 1, 2, 'Q');
      syncInTurn(all);
      expectLines(['abc>Q', 'end'], carol, await room.harness.joinDetached(bob, 'dave'));
    });

    test('typing in front of a tab that both participants join behind it', async () => {
      const room = await openRoom(ids, ['One', '>fghi', '>jk', 'end']);
      const { alice, bob, type, join, expectLines } = room;
      room.pause();
      join(alice, 1);
      join(alice, 0);
      type(bob, 1, 5, 'Q');
      join(bob, 1);
      room.resume();
      expectLines(['One>fghiQ>jk', 'end'], await room.harness.join(bob, 'carol'));
    });

    // Undoing one participant's joins brings a paragraph back that shows one letter. A tab its
    // text still holds shows elsewhere, and the typing beside that letter does not follow it.
    test('typing in a paragraph that an undo of two joins brings back', async () => {
      const room = await openRoom(ids, ['abc', 'f>', '>h', 'end']);
      const { alice, bob, type, join, split, expectLines } = room;
      const carol = await room.harness.joinDetached(alice, 'carol');
      const sync = (): void => syncInTurn([alice, bob, carol]);
      room.pause();
      join(alice, 1);
      join(bob, 1);
      join(bob, 0);
      split(carol, 0, 1);
      split(bob, 0, 2);
      type(alice, 0, 2, 'B');
      sync();
      join(carol, 1);
      join(carol, 0);
      expect(bob.room.session.undo()).toBe(true);
      sync();
      expectLines(['abBcf>>', 'h', 'end'], carol);
      type(bob, 1, 0, 'Z');
      sync();
      expectLines(['abBcf>>', 'Zh', 'end'], carol, await room.harness.joinDetached(bob, 'dave'));
    });
  });
}
