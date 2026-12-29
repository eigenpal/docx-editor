/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// CC-67. In w:body (CT_Body, ECMA-376 Part 1 §17.2.2), the two w:p elements
// (CT_P, §17.3.1.22) can hold copies of the same w:t (CT_Text, §17.3.3.31)
// in a w:r (CT_R, §17.3.2.25). Keep the letters once, including in the DOCX.
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { collectKind, loadPackage, packageDigest, saveReopenDigest } from './document-support.ts';

const document = zipDocument(
  ['A', 'B', '012'].map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('') +
    '<w:sectPr/>'
);

function lines(peer: Peer) {
  const body = peer.store.bodyStore().part.root.children.find((node) => node.kind === 'body');
  if (!body || body.kind !== 'body') throw new Error('Missing body');
  // Final section properties stay last (w:sectPr, CT_SectPr, §17.6.17).
  expect(body.children.at(-1)?.localName).toBe('sectPr');
  return body.children.filter((node) => node.kind === 'paragraph').map((node) => nodeText(node));
}

function send(from: Peer, ...to: Peer[]) {
  for (const peer of to) {
    Y.applyUpdate(
      peer.ydoc,
      Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(peer.ydoc)),
      'relay'
    );
  }
}

for (const reverse of [false, true]) {
  const harness = createPeerHarness(
    'duplicate-copy-after-redo',
    { offlineEditing: true },
    { alice: reverse ? 3000 : 1000, bob: 2000, carol: reverse ? 1000 : 3000 }
  );
  afterEach(() => {
    setSystemTime();
    harness.cleanup();
  });

  function join(peer: Peer, at: number) {
    harness.apply(peer, [
      {
        op: 'joinParagraphs',
        firstId: harness.paragraphIdAt(peer, at),
        secondId: harness.paragraphIdAt(peer, at + 1),
      },
    ]);
  }

  async function check(peers: Peer[], tail: string, restored = false) {
    const fresh = await harness.joinDetached(peers[0]!, 'fresh');
    try {
      const view = lines(fresh);
      // A separate placement case remains before both writers redo their edits.
      // Check the number of paragraphs and the exact letter order at every step.
      expect(view).toHaveLength(2);
      expect(view[0]!.startsWith('AB')).toBe(true);
      expect(view.join('')).toBe('AB' + tail);
      if (restored) expect(view).toEqual(['AB', tail]);
      const digest = saveReopenDigest(harness.packageOf(fresh));
      for (const peer of [...peers, fresh]) {
        expect(peer.room.session.status()).toBe('ready');
        expect(lines(peer)).toEqual(view);
        const saved = loadPackage(peer.port.save());
        expect(collectKind(saved, 'paragraph').map(nodeText)).toEqual(view);
        expect(packageDigest(saved)).toEqual(digest);
      }
    } finally {
      harness.leave(fresh);
    }
  }

  for (const remove of [false, true]) {
    for (const early of [false, true]) {
      test(`CC-67: Redo keeps one copy of joined text, remove=${remove}, early=${early}, reverse=${reverse}`, async () => {
        const start = 1_800_000_000_000;
        setSystemTime(new Date(start));
        const { alice, bob, pause } = await harness.pair(document);
        pause();
        const carol = await harness.joinDetached(alice, 'carol');
        const peers = [alice, bob, carol];

        join(alice, 0);
        join(carol, 1);
        send(alice, bob);
        send(carol, alice, bob);
        expect(lines(alice)).toEqual(['AB012']);
        expect(lines(bob)).toEqual(['AB012']);

        // Each writer takes a copy of 012 into the joined paragraph before either sees the other edit.
        setSystemTime(new Date(start + 3_000));
        harness.apply(bob, [
          { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 0), offset: 3, text: 'X' },
        ]);
        const paragraphId = harness.paragraphIdAt(alice, 0);
        harness.apply(alice, [
          remove
            ? { op: 'deleteText', paragraphId, start: 4, end: 5 }
            : { op: 'insertText', paragraphId, offset: 4, text: 'Y' },
        ]);
        const ending = remove ? '1' : '1Y2';
        expect(lines(alice)).toEqual(['AB0' + ending]);
        expect(lines(bob)).toEqual(['AB0X12']);
        if (early) {
          expect(alice.room.session.undo()).toBe(true);
          expect(lines(alice)).toEqual(['AB012']);
          expect(alice.room.session.redo()).toBe(true);
          expect(lines(alice)).toEqual(['AB0' + ending]);
        }
        expect(carol.room.session.undo()).toBe(true);
        expect(lines(carol)).toEqual(['A', 'B', '012']);
        send(bob, alice);
        send(alice, bob);
        expect(lines(bob)).toEqual(['AB0X' + ending]);
        send(carol, bob);
        send(bob, alice, carol);
        await check(peers, '0X' + ending);

        setSystemTime(new Date(start + 6_000));
        expect(alice.room.session.undo()).toBe(true);
        send(alice, bob, carol);
        await check(peers, '0X12');
        expect(alice.room.session.redo()).toBe(true);
        send(alice, bob, carol);
        await check(peers, '0X' + ending);
        expect(bob.room.session.undo()).toBe(true);
        send(bob, alice, carol);
        await check(peers, '0' + ending, true);
        expect(bob.room.session.redo()).toBe(true);
        send(bob, alice, carol);
        await check(peers, '0X' + ending, true);

        harness.apply(carol, [
          { op: 'insertText', paragraphId: harness.paragraphIdAt(carol, 1), offset: 2, text: '!' },
        ]);
        send(carol, alice, bob);
        await check(peers, '0X!' + ending, true);
      });
    }
  }
}
