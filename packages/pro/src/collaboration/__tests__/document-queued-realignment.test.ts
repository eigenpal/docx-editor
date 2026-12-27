/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// CC-60. Keep w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) in w:body (CT_Body,
// §17.2.2) before its final w:sectPr (CT_SectPr, §17.6.17). Each w:r
// (CT_R, §17.3.2.25) keeps its w:t (CT_Text, §17.3.3.31).
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import { ORIGIN_IDS } from '@docx-editor.dev/core/store';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { loadPackage, packageDigest, saveReopenDigest } from './document-support.ts';

const start = 1_800_000_000_000;
const document = zipDocument(
  ['A1', 'B2', 'C3', 'D4'].map((value) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`).join('') +
    '<w:sectPr/>'
);

const harness = createPeerHarness(
  'queued-realignment',
  { offlineEditing: true },
  { alice: 1000, bob: 2000 }
);
afterEach(() => {
  setSystemTime();
  harness.cleanup();
});

function relay(from: Peer, to: Peer) {
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)), 'relay');
}

function lines(peer: Peer) {
  const body = peer.store.bodyStore().part.root.children.find((node) => node.kind === 'body');
  if (!body || body.kind !== 'body') throw new Error('Missing body');
  const last = body.children.at(-1);
  expect(last?.localName).toBe('sectPr');
  return body.children.filter((node) => node.kind === 'paragraph').map((node) => nodeText(node));
}

function join(peer: Peer, index: number) {
  harness.apply(peer, [
    {
      op: 'joinParagraphs',
      firstId: harness.paragraphIdAt(peer, index),
      secondId: harness.paragraphIdAt(peer, index + 1),
    },
  ]);
}

async function check(bob: Peer, alice: Peer, expected: string[]) {
  relay(bob, alice);
  const fresh = await harness.joinDetached(bob, 'fresh');
  try {
    const saved = saveReopenDigest(harness.packageOf(fresh));
    for (const peer of [bob, alice, fresh]) {
      expect(lines(peer)).toEqual(expected);
      expect(peer.room.session.status()).toBe('ready');
      expect(peer.room.session.statusSnapshot().lastFailure).toBeUndefined();
      expect(packageDigest(loadPackage(peer.port.save()))).toEqual(saved);
      if (peer !== bob) harness.expectConverged(bob, peer);
    }
  } finally {
    harness.leave(fresh);
  }
}

for (const last of ['insertText', 'deleteText'] as const) {
  test(`CC-60: keep the listener's ${last} after a join during a local split`, async () => {
    setSystemTime(new Date(start));
    const { alice, bob, pause } = await harness.pair(document);
    pause();
    // A split gives the store new shared IDs. The listener sees those IDs and
    // commits twice while the store still publishes the split.
    let seen: string[] | undefined;
    const stop = bob.store.subscribe((event) => {
      if (event.origin !== ORIGIN_IDS.mutationRemote) return;
      stop();
      seen = lines(bob);
      join(bob, 2);
      const paragraphId = harness.paragraphIdAt(bob, 2);
      if (last === 'insertText')
        harness.apply(bob, [{ op: last, paragraphId, offset: 0, text: '!' }]);
      else harness.apply(bob, [{ op: last, paragraphId, start: 0, end: 1 }]);
    });
    harness.apply(bob, [
      { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(bob, 0), offset: 1 },
    ]);
    expect(seen).toEqual(['A', '1', 'B2', 'C3', 'D4']);
    const joined = last === 'insertText' ? '!B2C3' : '2C3';
    const wanted = ['A', '1', joined, 'D4'];
    await check(bob, alice, wanted);
    expect(bob.room.session.undo()).toBe(true);
    await check(bob, alice, ['A1', 'B2', 'C3', 'D4']);
    expect(bob.room.session.redo()).toBe(true);
    await check(bob, alice, wanted);
    setSystemTime(new Date(start + 3000));
    harness.apply(bob, [
      { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 2), offset: 1, text: '+' },
    ]);
    await check(bob, alice, ['A', '1', joined.slice(0, 1) + '+' + joined.slice(1), 'D4']);
  });
}
