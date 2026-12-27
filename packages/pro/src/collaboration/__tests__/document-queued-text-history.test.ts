/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// CC-53. Undo restores w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) without
// deleting a later writer's w:t (CT_Text, §17.3.3.31) in w:r (CT_R, §17.3.2.25).
import { afterEach, expect, setSystemTime, test } from 'bun:test';
import * as Y from 'yjs';
import { ORIGIN_IDS } from '@docx-editor.dev/core/store';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { loadPackage, packageDigest, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness(
  'queued-text-history',
  { offlineEditing: true },
  { alice: 1000, bob: 2000, carol: 3000 }
);
const start = 1_800_000_000_000;

afterEach(() => {
  setSystemTime();
  harness.cleanup();
});

function relay(from: Peer, to: Peer) {
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)), 'relay');
}

function type(peer: Peer, text: string, paragraph = 0) {
  harness.apply(peer, [
    { op: 'insertText', paragraphId: harness.paragraphIdAt(peer, paragraph), offset: 0, text },
  ]);
}

function lines(peer: Peer) {
  const body = peer.store.bodyStore().part.root.children.find((node) => node.kind === 'body');
  if (!body || body.kind !== 'body') throw new Error('Missing body');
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

async function verifyHistory(bob: Peer, peers: Peer[], expected: string[]) {
  for (const peer of peers) relay(bob, peer);
  const fresh = await harness.joinDetached(bob, 'fresh');
  try {
    const saved = saveReopenDigest(harness.packageOf(fresh));
    for (const peer of [bob, ...peers, fresh]) {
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

// A response can arrive when both joins have run but Yjs has observed only
// the first. The second Undo entry must not claim the response's w:t.
for (const grouped of [true, false])
  for (const event of ['beforeObserverCalls', 'afterTransaction', 'update', 'updateV2'] as const) {
    test(`Undo keeps a peer's prefix delivered during ${event} of the first join, grouped=${grouped}`, async () => {
      const original = ['Seed', 'A', 'B', 'C', 'D', 'Tail'];
      const bytes = zipDocument(
        original.map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join('') + '<w:sectPr/>'
      );
      const { alice, bob, pause } = await harness.pair(bytes);
      pause();
      const session = bob.room.session;
      type(alice, '!');
      const carol = await harness.joinDetached(alice, 'carol');
      type(carol, 'K');
      let delivered = false;
      const reply = (tx: Y.Transaction) => {
        if (!tx.local || delivered) return;
        delivered = true;
        relay(carol, bob);
      };
      if (event === 'update' || event === 'updateV2') {
        bob.ydoc.on(event, (_data, _origin, _doc, tx) => reply(tx));
      } else bob.ydoc.on(event, reply);
      const stop = bob.store.subscribe((change) => {
        if (change.origin !== ORIGIN_IDS.mutationRemote) return;
        stop();
        join(bob, 1);
        join(bob, 2);
      });
      const group = grouped ? session.beginUndoGroup() : undefined;
      setSystemTime(new Date(start));
      try {
        relay(alice, bob);
      } finally {
        setSystemTime();
        group?.end();
      }
      expect(delivered).toBe(true);
      const verify = (want: string[]) => verifyHistory(bob, [alice, carol], want);
      const joined = ['K!Seed', 'AB', 'CD', 'Tail'];
      const apart = ['K!Seed', ...original.slice(1)];
      await verify(joined);
      expect(session.undo()).toBe(true);
      await verify(apart);
      expect(session.undo()).toBe(false);
      expect(session.redo()).toBe(true);
      await verify(joined);
      expect(session.undo()).toBe(true);
      await verify(apart);
      type(bob, 'x');
      await verify(['xK!Seed', ...apart.slice(1)]);
      expect(session.undo()).toBe(true);
      await verify(apart);
    });
  }

// When both participants join the same pair, the session can write the
// surviving deletion again. It belongs to the join, even if another
// journal in the same step finished before the repair.
for (const grouped of [true, false]) {
  test(`Undo keeps a peer's restored paragraph after the same join, grouped=${grouped}`, async () => {
    const bytes = zipDocument(
      ['Seed', 'A', 'B', 'C', 'Tail'].map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join('') +
        '<w:sectPr/>'
    );
    const { alice, bob, pause } = await harness.pair(bytes);
    pause();
    // Carol wins the concurrent deletion. Her Undo makes Bob reapply his own.
    const carol = await harness.joinDetached(alice, 'carol');
    const session = bob.room.session;
    const group = grouped ? session.beginUndoGroup() : undefined;
    let delivered = false;
    setSystemTime(new Date(start));
    try {
      join(bob, 1);
      join(carol, 1);
      relay(bob, carol);
      relay(carol, bob);
      relay(bob, alice);
      type(alice, '!');
      expect(carol.room.session.undo()).toBe(true);
      bob.ydoc.on('beforeObserverCalls', (tx) => {
        if (tx.local || delivered) return;
        delivered = true;
        relay(carol, bob);
      });
      const stop = bob.store.subscribe((change) => {
        if (change.origin !== ORIGIN_IDS.mutationRemote) return;
        stop();
        type(bob, 'x');
      });
      relay(alice, bob);
    } finally {
      setSystemTime();
      group?.end();
    }
    expect(delivered).toBe(true);
    const verify = (want: string[]) => verifyHistory(bob, [alice, carol], want);
    const apart = ['!Seed', 'A', 'B', 'C', 'Tail'];
    const together = ['x!Seed', 'AB', 'C', 'Tail'];
    await verify(together);
    expect(session.undo()).toBe(true);
    await verify(apart);
    expect(session.undo()).toBe(false);
    expect(session.redo()).toBe(true);
    await verify(together);
    expect(session.undo()).toBe(true);
    await verify(apart);
    type(bob, 'z');
    await verify(['z!Seed', ...apart.slice(1)]);
  });
}

// The two letters can share one Yjs item. Undo of the local move can put
// them back under a new item ID. Only the author decides which letters stay.
for (const action of [
  'first',
  'last',
  'both',
  'replace',
  'undo-redo',
  'restore',
  'restore-now',
  'other',
] as const) {
  test(`Two Undo commands preserve a peer's edit to identical letters for ${action}`, async () => {
    const bytes = zipDocument(
      ['Seed', 'A', 'B', 'C', 'D', 'Tail']
        .map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`)
        .join('') + '<w:sectPr/>'
    );
    const { alice, bob, pause } = await harness.pair(bytes);
    pause();
    type(alice, '!');
    const carol = await harness.joinDetached(alice, 'carol');
    setSystemTime(new Date(start));
    type(carol, 'KK', 1);
    // Deliver the initial insert and a partial deletion with its Undo while
    // Bob still waits for the second join to enter his history.
    const insert = Y.encodeStateAsUpdate(carol.ydoc, Y.encodeStateVector(alice.ydoc));
    if (action === 'restore-now') {
      setSystemTime(new Date(start + 3000));
      const paragraphId = harness.paragraphIdAt(carol, 1);
      harness.apply(carol, [{ op: 'deleteText', paragraphId, start: 0, end: 1 }]);
      expect(carol.room.session.undo()).toBe(true);
    }
    let delivered = false;
    bob.ydoc.on('update', (_bytes, _origin, _doc, tx) => {
      if (!tx.local || delivered) return;
      delivered = true;
      Y.applyUpdate(bob.ydoc, insert, 'relay');
      if (action === 'restore-now') relay(carol, bob);
    });
    const stop = bob.store.subscribe((change) => {
      if (change.origin !== ORIGIN_IDS.mutationRemote) return;
      stop();
      join(bob, 1);
      join(bob, 2);
    });
    const session = bob.room.session;
    const group = session.beginUndoGroup();
    try {
      relay(alice, bob);
    } finally {
      group.end();
    }
    expect(delivered).toBe(true);
    expect(lines(bob)).toEqual(['!Seed', 'KKAB', 'CD', 'Tail']);
    setSystemTime(new Date(start + 6000));
    join(bob, 0);
    let prefix = 'KK';
    if (action === 'undo-redo') {
      expect(carol.room.session.undo()).toBe(true);
      expect(carol.room.session.redo()).toBe(true);
    } else if (action !== 'restore-now') {
      const paragraphId = harness.paragraphIdAt(carol, action === 'other' ? 5 : 1);
      const from = action === 'last' ? 1 : 0;
      const end = action === 'both' ? 2 : from + 1;
      harness.apply(carol, [{ op: 'deleteText', paragraphId, start: from, end }]);
      if (action === 'restore') expect(carol.room.session.undo()).toBe(true);
      else if (action === 'replace') {
        type(carol, 'P', 1);
        prefix = 'PK';
      } else if (action !== 'other') prefix = action === 'both' ? '' : 'K';
    }
    setSystemTime();
    relay(carol, bob);
    const verify = (want: string[]) => verifyHistory(bob, [alice, carol], want);
    const tail = action === 'other' ? 'ail' : 'Tail';
    const joined = ['!Seed' + prefix + 'AB', 'CD', tail];
    const first = ['!Seed', prefix + 'AB', 'CD', tail];
    await verify(joined);
    expect(session.undo()).toBe(true);
    await verify(first);
    expect(session.undo()).toBe(true);
    await verify(['!Seed', prefix + 'A', 'B', 'C', 'D', tail]);
    expect(session.undo()).toBe(false);
    expect(session.redo()).toBe(true);
    await verify(first);
    expect(session.redo()).toBe(true);
    await verify(joined);
  });
}

// The third join moves the visible K out of the paragraph that Carol
// edited. The three joins belong to one Undo command.
for (const cancel of [false, true]) {
  test(`Undo of a group restores the peer's paragraph after a second move, cancel=${cancel}`, async () => {
    const bytes = zipDocument(
      ['Seed', 'A', 'B', 'C', 'D', 'Tail']
        .map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`)
        .join('') + '<w:sectPr/>'
    );
    const { alice, bob, pause } = await harness.pair(bytes);
    pause();
    type(alice, '!');
    const carol = await harness.joinDetached(alice, 'carol');
    type(carol, 'K', 2);
    let delivered = false;
    bob.ydoc.on('update', (_bytes, _origin, _doc, tx) => {
      if (!tx.local || delivered) return;
      delivered = true;
      relay(carol, bob);
    });
    const stop = bob.store.subscribe((event) => {
      if (event.origin !== ORIGIN_IDS.mutationRemote) return;
      stop();
      join(bob, 1);
      join(bob, 2);
    });
    const session = bob.room.session;
    const group = session.beginUndoGroup();
    try {
      relay(alice, bob);
      expect(delivered).toBe(true);
      expect(lines(bob)).toEqual(['!Seed', 'AKB', 'CD', 'Tail']);
      join(bob, 0);
      if (cancel) {
        expect(carol.room.session.undo()).toBe(true);
        relay(carol, bob);
      }
    } finally {
      group.end();
    }
    const original = cancel ? 'B' : 'KB';
    const joined = ['!SeedA' + original, 'CD', 'Tail'];
    const verify = (want: string[]) => verifyHistory(bob, [alice, carol], want);
    await verify(joined);
    expect(session.undo()).toBe(true);
    await verify(['!Seed', 'A', original, 'C', 'D', 'Tail']);
    expect(session.undo()).toBe(false);
    expect(session.redo()).toBe(true);
    await verify(joined);
  });
}
