/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// CC-61. Keep w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) in w:body (CT_Body,
// §17.2.2) before its final w:sectPr (CT_SectPr, §17.6.17). Each w:r
// (CT_R, §17.3.2.25) keeps its w:t (CT_Text, §17.3.3.31).
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { collectKind, loadPackage, packageDigest, saveReopenDigest } from './document-support.ts';

type Harness = ReturnType<typeof createPeerHarness>;
const start = 1_800_000_000_000;
// Direct formatting uses w:rPr (CT_RPr, ECMA-376 Part 1 §17.3.2.28)
// and w:b (CT_OnOff, §17.3.2.1). B must not lend its bold mark to C.
function sample(bold: boolean) {
  return zipDocument(
    ['A', 'B', 'C', 'Z']
      .map((value) => {
        const mark = bold && value === 'B' ? '<w:rPr><w:b/></w:rPr>' : '';
        return `<w:p><w:r>${mark}<w:t>${value}</w:t></w:r></w:p>`;
      })
      .join('') + '<w:sectPr/>'
  );
}

function boldText(pkg: ReturnType<typeof loadPackage>) {
  return collectKind(pkg, 'run')
    .filter((run) =>
      run.children.some(
        (child) =>
          child.kind === 'runProperties' && child.children.some((prop) => prop.localName === 'b')
      )
    )
    .map(nodeText)
    .join('');
}

afterEach(() => setSystemTime());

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

function join(harness: Harness, peer: Peer, index: number) {
  harness.apply(peer, [
    {
      op: 'joinParagraphs',
      firstId: harness.paragraphIdAt(peer, index),
      secondId: harness.paragraphIdAt(peer, index + 1),
    },
  ]);
}

async function check(
  harness: Harness,
  bob: Peer,
  peers: Peer[],
  expected: string[],
  bold: boolean
) {
  for (const peer of peers) relay(bob, peer);
  const fresh = await harness.joinDetached(bob, 'fresh');
  try {
    const saved = saveReopenDigest(harness.packageOf(fresh));
    for (const peer of [bob, ...peers, fresh]) {
      expect(lines(peer)).toEqual(expected);
      expect(peer.room.session.status()).toBe('ready');
      expect(peer.room.session.statusSnapshot().lastFailure).toBeUndefined();
      const file = loadPackage(peer.port.save());
      expect(packageDigest(file)).toEqual(saved);
      if (bold) {
        expect(boldText(harness.packageOf(peer))).toBe('B');
        expect(boldText(file)).toBe('B');
      }
      if (peer !== bob) harness.expectConverged(bob, peer);
    }
  } finally {
    harness.leave(fresh);
  }
}

// Alice can repair the deletion that Carol's Undo cleared. Bob can already
// have joined the restored paragraph with C by the time that repair arrives.
function sync(alice: Peer, bob: Peer, carol: Peer) {
  relay(bob, carol);
  relay(bob, alice);
  relay(carol, alice);
  relay(alice, bob);
  relay(alice, carol);
  relay(carol, bob);
}

for (const aliceId of [1000, 4000]) {
  for (const action of [
    'join',
    'join after both updates',
    'join after bold text',
    'delete',
  ] as const) {
    test(`CC-61: ${action} after a peer restores a shared break, Alice ${aliceId}`, async () => {
      const harness = createPeerHarness(
        'restored-break',
        { offlineEditing: true },
        { alice: aliceId, bob: 2000, carol: 3000 }
      );
      try {
        setSystemTime(new Date(start));
        const bold = action === 'join after bold text';
        const { alice, bob, pause } = await harness.pair(sample(bold));
        pause();
        const carol = await harness.joinDetached(alice, 'carol');
        const peers = [alice, carol];
        join(harness, alice, 0);
        join(harness, carol, 0);
        relay(alice, bob);
        if (action === 'join after both updates') relay(carol, bob);
        expect(carol.room.session.undo()).toBe(true);
        relay(carol, bob);
        // One client order restores the original holder of B. Its visible
        // text is empty because the joined paragraph already shows B.
        const shown = lines(bob);
        const target = shown.indexOf('C');
        expect(shown).toEqual(target === 2 ? ['AB', '', 'C', 'Z'] : ['AB', 'C', 'Z']);
        if (action === 'delete') {
          harness.apply(bob, [
            { op: 'deleteText', paragraphId: harness.paragraphIdAt(bob, target), start: 0, end: 1 },
          ]);
        } else {
          join(harness, bob, target - 1);
        }
        const verify = async (wanted: string[]) => {
          sync(alice, bob, carol);
          sync(alice, bob, carol);
          await check(harness, bob, peers, wanted, bold);
        };
        const result = action === 'delete' ? ['AB', '', 'Z'] : ['ABC', 'Z'];
        await verify(result);
        expect(bob.room.session.undo()).toBe(true);
        await verify(['AB', 'C', 'Z']);
        expect(bob.room.session.redo()).toBe(true);
        await verify(result);
        if (action === 'join') {
          setSystemTime(new Date(start + 3000));
          harness.apply(bob, [
            { op: 'insertText', paragraphId: harness.paragraphIdAt(bob, 0), offset: 2, text: '!' },
          ]);
          await verify(['AB!C', 'Z']);
        }
      } finally {
        harness.cleanup();
      }
    });
  }
}
