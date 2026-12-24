/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// CC-64. Restore w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) without moving
// a later writer's w:t (CT_Text, §17.3.3.31) in w:r (CT_R, §17.3.2.25).
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { collectKind, loadPackage, packageDigest, saveReopenDigest } from './document-support.ts';

const seed = zipDocument(
  ['aa', 'bb', 'cc'].map((s) => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`).join('') + '<w:sectPr/>'
);

function relay(from: Peer, to: Peer) {
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)), 'relay');
}

for (const reverse of [false, true]) {
  describe(`CC-64 with the typist ordered ${reverse ? 'last' : 'first'}`, () => {
    const harness = createPeerHarness(
      'withdrawn-anchor',
      { offlineEditing: true },
      { alice: reverse ? 3 : 1, bob: 2, carol: reverse ? 1 : 3 }
    );
    afterEach(() => {
      setSystemTime();
      harness.cleanup();
    });

    function join(bob: Peer, first: number) {
      harness.apply(bob, [
        {
          op: 'joinParagraphs',
          firstId: harness.paragraphIdAt(bob, first),
          secondId: harness.paragraphIdAt(bob, first + 1),
        },
      ]);
    }

    function type(peer: Peer, paragraph: number, offset: number, text: string) {
      harness.apply(peer, [
        { op: 'insertText', paragraphId: harness.paragraphIdAt(peer, paragraph), offset, text },
      ]);
    }

    async function prepare(word: string, offset: number, group: boolean) {
      setSystemTime(new Date(1_800_000_000_000));
      const { alice, bob, pause } = await harness.pair(seed);
      pause();
      const carol = await harness.joinDetached(alice, 'carol');
      const peers = reverse ? [carol, bob, alice] : [alice, bob, carol];
      function sync() {
        for (const from of peers) for (const to of peers) if (from !== to) relay(from, to);
      }

      async function check(expected: string[]) {
        sync();
        const fresh = await harness.joinDetached(bob, 'fresh');
        try {
          const saved = saveReopenDigest(harness.packageOf(fresh));
          for (const peer of [...peers, fresh]) {
            expect(peer.room.session.status()).toBe('ready');
            expect(peer.room.session.statusSnapshot().lastFailure).toBeUndefined();
            const reopened = loadPackage(peer.port.save());
            for (const pkg of [harness.packageOf(peer), reopened]) {
              expect(collectKind(pkg, 'paragraph').map(nodeText)).toEqual(expected);
            }
            expect(packageDigest(reopened)).toEqual(saved);
            if (peer !== bob) harness.expectConverged(bob, peer);
          }
        } finally {
          harness.leave(fresh);
        }
      }

      // Carol types between the two b characters before she sees Bob's join.
      type(carol, 1, 1, word);
      const batch = group ? bob.room.session.beginUndoGroup() : undefined;
      if (group) join(bob, 1);
      join(bob, 0);
      batch?.end();
      const joined = (middle: string) => (group ? [`aab${middle}bcc`] : [`aab${middle}b`, 'cc']);
      await check(joined(word));
      setSystemTime(new Date(1_800_000_002_000));
      type(alice, 0, 3 + offset, '!');
      return { alice, bob, carol, sync, check, joined };
    }

    for (const [word, offset, group] of [
      ['K', 1, false],
      ['KK', 1, true],
      ['KQ', 1, false],
      ['🐳', 2, true],
      ['K'.repeat(16), 16, false],
    ] as const) {
      test(`keep the next edit at offset ${offset} in ${word} when the author undoes the word`, async () => {
        const { alice, bob, carol, sync, check, joined } = await prepare(word, offset, group);
        if (reverse) sync();
        expect(carol.room.session.undo()).toBe(true);
        await check(joined('!'));
        expect(bob.room.session.undo()).toBe(true);
        const restored = ['aa', 'b!b', 'cc'];
        await check(restored);

        // Redo must place the word around the later edit in its original order.
        expect(carol.room.session.redo()).toBe(true);
        await check(['aa', `b${word.slice(0, offset)}!${word.slice(offset)}b`, 'cc']);
        expect(carol.room.session.undo()).toBe(true);
        await check(restored);
        expect(bob.room.session.redo()).toBe(true);
        await check(joined('!'));
        expect(bob.room.session.undo()).toBe(true);
        await check(restored);
        // Only Alice owns the exclamation point.
        expect(alice.room.session.undo()).toBe(true);
        await check(['aa', 'bb', 'cc']);
        expect(alice.room.session.redo()).toBe(true);
        await check(restored);
      });
    }

    test('keep the word when the author leaves it in place', async () => {
      const { bob, check, joined } = await prepare('K', 1, false);
      await check(joined('K!'));
      expect(bob.room.session.undo()).toBe(true);
      await check(['aa', 'bK!b', 'cc']);
      expect(bob.room.session.redo()).toBe(true);
      await check(joined('K!'));
    });

    test('undoing an explicit deletion restores the word before the later edit', async () => {
      const { bob, carol, check, joined, sync } = await prepare('K', 1, false);
      harness.apply(carol, [
        { op: 'deleteText', paragraphId: harness.paragraphIdAt(carol, 0), start: 3, end: 4 },
      ]);
      await check(joined('!'));
      expect(bob.room.session.undo()).toBe(true);
      sync();
      // This checks recovery. Placement while the explicit deletion stands is separate.
      expect(carol.room.session.undo()).toBe(true);
      await check(['aa', 'bK!b', 'cc']);
    });
  });
}
