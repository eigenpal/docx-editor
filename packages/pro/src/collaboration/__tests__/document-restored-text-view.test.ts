/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// CC-66. A w:body (CT_Body, ECMA-376 Part 1 §17.2.2) holds w:p
// (CT_P, §17.3.1.22). Each w:r (CT_R, §17.3.2.25) shows literal w:t
// (CT_Text, §17.3.3.31). Keep w:sectPr (CT_SectPr, §17.6.17) last.
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { collectKind, loadPackage, packageDigest, saveReopenDigest } from './document-support.ts';

const original = ['cc', 'dd', 'ee', 'ff'];
const document = zipDocument(
  original.map((word) => `<w:p><w:r><w:t>${word}</w:t></w:r></w:p>`).join('') + '<w:sectPr/>'
);

function lines(peer: Peer) {
  const body = peer.store.bodyStore().part.root.children.find((node) => node.kind === 'body');
  if (!body || body.kind !== 'body') throw new Error('Missing body');
  expect(body.children.at(-1)?.localName).toBe('sectPr');
  return body.children.filter((node) => node.kind === 'paragraph').map((node) => nodeText(node));
}

function deliver(from: Peer, to: Peer) {
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)), 'relay');
}

afterEach(() => {
  setSystemTime();
});

for (const reverse of [false, true]) {
  const harness = createPeerHarness(
    'restored-paragraphs',
    { offlineEditing: true },
    { alice: reverse ? 3000 : 1000, bob: 2000, carol: reverse ? 1000 : 3000 }
  );
  afterEach(() => harness.cleanup());

  function join(peer: Peer, at: number) {
    harness.apply(peer, [
      {
        op: 'joinParagraphs',
        firstId: harness.paragraphIdAt(peer, at),
        secondId: harness.paragraphIdAt(peer, at + 1),
      },
    ]);
  }

  function insert(peer: Peer, at: number, offset: number, text: string) {
    harness.apply(peer, [
      { op: 'insertText', paragraphId: harness.paragraphIdAt(peer, at), offset, text },
    ]);
  }

  async function check(peers: Peer[], expected: string[]) {
    const reader = await harness.joinDetached(peers[0]!, 'fresh');
    try {
      const saved = saveReopenDigest(harness.packageOf(reader));
      for (const peer of [...peers, reader]) {
        expect(peer.room.session.status()).toBe('ready');
        expect(lines(peer)).toEqual(expected);
        const reopened = loadPackage(peer.port.save());
        expect(collectKind(reopened, 'paragraph').map(nodeText)).toEqual(expected);
        expect(packageDigest(reopened)).toEqual(saved);
      }
    } finally {
      harness.leave(reader);
    }
  }

  for (const grouped of [true, false]) {
    for (const together of [true, false]) {
      test(`CC-66: a restored final word stays visible after Undo and Redo, grouped=${grouped}, together=${together}, reverse=${reverse}`, async () => {
        const start = 1_800_000_000_000;
        setSystemTime(new Date(start));
        const { alice, bob, pause } = await harness.pair(document);
        pause();
        const carol = await harness.joinDetached(alice, 'carol');
        const peers = [alice, bob, carol];
        join(alice, 0);
        const group = grouped ? carol.room.session.beginUndoGroup() : undefined;
        try {
          join(carol, 2);
          // Only an explicit group should capture both joins in one Undo.
          setSystemTime(new Date(start + 1_000));
          join(carol, 1);
        } finally {
          group?.end();
        }
        deliver(alice, bob);
        deliver(carol, bob);
        expect(lines(bob)).toEqual(['ccddeeff']);
        expect(carol.room.session.undo()).toBe(true);
        if (!grouped) expect(carol.room.session.undo()).toBe(true);
        expect(lines(carol)).toEqual(original);
        insert(bob, 0, 5, 'X');
        expect(lines(bob)).toEqual(['ccddeXeff']);
        deliver(carol, bob);
        deliver(bob, carol);
        deliver(bob, alice);
        deliver(carol, alice);
        // Placement at Carol's Undo remains a separate check. No text may disappear here.
        for (const peer of peers) {
          expect(lines(peer)).toHaveLength(3);
          expect(lines(peer).join('')).toBe('ccddeXeff');
        }

        expect(bob.room.session.undo()).toBe(true);
        if (!together) {
          deliver(bob, alice);
          deliver(bob, carol);
        }
        await check(together ? [bob] : peers, ['ccdd', 'ee', 'ff']);
        expect(bob.room.session.redo()).toBe(true);
        deliver(bob, alice);
        deliver(bob, carol);
        await check(peers, ['ccdd', 'eXe', 'ff']);

        insert(alice, 2, 1, '!');
        deliver(alice, bob);
        deliver(alice, carol);
        await check(peers, ['ccdd', 'eXe', 'f!f']);
      });
    }
  }
}
