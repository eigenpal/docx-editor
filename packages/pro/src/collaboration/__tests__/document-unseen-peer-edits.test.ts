/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// CC-65. In w:body (CT_Body, ECMA-376 Part 1 §17.2.2), w:p (CT_P,
// §17.3.1.22) contains w:r (CT_R, §17.3.2.25) with literal w:t (CT_Text,
// §17.3.3.31). Keep w:sectPr (CT_SectPr, §17.6.17) last after each edit.
import { recordsOf } from './room-records-support.ts';
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { ORIGIN_IDS } from '@docx-editor.dev/core/store';
import { INLINE_FIELD } from '../document/paragraph-text.ts';
import { PACKAGE_NODES_KEY } from '../document/schema.ts';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { collectKind, loadPackage, packageDigest, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness(
  'unseen-peer-edits',
  { offlineEditing: true },
  { alice: 1000, bob: 2000, carol: 3000 }
);
const seed = ['25 samples', 'River', 'Tail'];
function fixture(paragraphs: string[]) {
  return zipDocument(
    paragraphs.map((s) => `<w:p><w:r><w:t>${s}</w:t></w:r></w:p>`).join('') + '<w:sectPr/>'
  );
}
const bytes = fixture(seed);
const body = { kind: 'body' } as const;
const wait = 'collaboration-session-not-ready';

afterEach(() => harness.cleanup());

function relay(from: Peer, to: Peer) {
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)), 'relay');
}

function lines(peer: Peer) {
  const root = peer.store.bodyStore().part.root.children.find((node) => node.kind === 'body');
  if (!root || root.kind !== 'body') throw new Error('Missing body');
  expect(root.children.at(-1)?.localName).toBe('sectPr');
  return root.children
    .filter((child) => child.kind === 'paragraph')
    .map((child) => nodeText(child));
}

function prefix(peer: Peer, text: string, index = 0) {
  harness.apply(peer, [
    { op: 'insertText', paragraphId: harness.paragraphIdAt(peer, index), offset: 0, text },
  ]);
}

// The user chose the digit 2. Re-read the paragraph after a refusal. Applying
// the same offsets to 125 would delete the other participant's 1.
function removeTwo(peer: Peer) {
  const start = lines(peer)[0]!.indexOf('2');
  expect(start).toBeGreaterThanOrEqual(0);
  const paragraphId = harness.paragraphIdAt(peer, 0);
  const ops = [{ op: 'deleteText' as const, paragraphId, start, end: start + 1 }];
  const refusal = peer.room.session.gateOperations(ops, body);
  if (!refusal) harness.apply(peer, ops);
  return refusal;
}

async function verify(bob: Peer, peers: Peer[], expected: string[]) {
  for (const other of peers) relay(bob, other);
  const fresh = await harness.joinDetached(bob, 'fresh');
  try {
    const saved = saveReopenDigest(harness.packageOf(fresh));
    for (const peer of [bob, ...peers, fresh]) {
      expect(peer.room.session.status()).toBe('ready');
      expect(lines(peer)).toEqual(expected);
      const reopened = loadPackage(peer.port.save());
      expect(collectKind(reopened, 'paragraph').map(nodeText)).toEqual(expected);
      expect(packageDigest(reopened)).toEqual(saved);
    }
  } finally {
    harness.leave(fresh);
  }
}

async function retry(bob: Peer, peers: Peer[], tail: string) {
  const before = ['125 samples', 'River', tail];
  const after = ['15 samples', 'River', tail];
  const session = bob.room.session;
  expect(session.canUndo()).toBe(false);
  await verify(bob, peers, before);
  expect(removeTwo(bob)).toBeNull();
  await verify(bob, peers, after);
  expect(session.undo()).toBe(true);
  await verify(bob, peers, before);
  expect(session.undo()).toBe(false);
  expect(session.redo()).toBe(true);
  await verify(bob, peers, after);
}

for (const event of [
  'beforeAllTransactions',
  'beforeTransaction',
  'beforeObserverCalls',
  'observe',
  'observeDeep',
] as const) {
  test(`CC-65: wait for a peer's prefix during ${event}`, async () => {
    const { alice, bob, pause } = await harness.pair(bytes);
    pause();
    prefix(alice, '1');
    const calls: (string | null)[] = [];
    const attempt = () => {
      if (calls.length > 0) return;
      expect(lines(bob)).toEqual(seed);
      calls.push(removeTwo(bob));
    };
    const nodes = recordsOf(bob).getMap<Y.Map<unknown>>(PACKAGE_NODES_KEY);
    if (event === 'observe') {
      const first = [...nodes.values()]
        .map((n) => n.get(INLINE_FIELD))
        .find((text): text is Y.Text => text instanceof Y.Text && text.toString() === seed[0]);
      if (!first) throw new Error('Missing shared sample count');
      first.observe(attempt);
      try {
        relay(alice, bob);
      } finally {
        first.unobserve(attempt);
      }
    } else if (event === 'observeDeep') {
      nodes.observeDeep(attempt);
      try {
        relay(alice, bob);
      } finally {
        nodes.unobserveDeep(attempt);
      }
    } else {
      bob.ydoc.once(event, attempt);
      relay(alice, bob);
    }
    expect(calls).toEqual([wait]);
    await retry(bob, [alice], 'Tail');
  });
}

for (const listener of ['store', 'update'] as const) {
  for (const delivery of ['direct', 'queued', 'wrapped', 'peer then local'] as const) {
    test(`CC-65: the ${listener} listener waits for a prefix during ${delivery} delivery`, async () => {
      const { alice, bob, pause } = await harness.pair(bytes);
      pause();
      const carol = await harness.joinDetached(alice, 'carol');
      prefix(alice, '!', 2);
      prefix(carol, '1');
      bob.ydoc.once('beforeObserverCalls', () => {
        // A host can queue a local transaction before it accepts a reply.
        if (delivery === 'queued') bob.ydoc.transact(() => {}, 'host');
        if (delivery === 'wrapped') bob.ydoc.transact(() => relay(carol, bob), 'host');
        else relay(carol, bob);
        if (delivery === 'peer then local') bob.ydoc.transact(() => {}, 'host');
      });
      const calls: (string | null)[] = [];
      const attempt = () => {
        // A compact read includes the queued insertion in the first view.
        // The provider still has a pending transaction for the same paragraph.
        expect(lines(bob)).toEqual(['125 samples', 'River', '!Tail']);
        calls.push(removeTwo(bob));
      };
      if (listener === 'store') {
        const stop = bob.store.subscribe((change) => {
          if (change.origin !== ORIGIN_IDS.mutationRemote) return;
          stop();
          attempt();
        });
      } else bob.ydoc.once('update', attempt);
      relay(alice, bob);
      expect(calls).toEqual([wait]);
      await retry(bob, [alice, carol], '!Tail');
    });
  }
}

function tryJoin(peer: Peer, at: number) {
  const ops = [
    {
      op: 'joinParagraphs' as const,
      firstId: harness.paragraphIdAt(peer, at),
      secondId: harness.paragraphIdAt(peer, at + 1),
    },
  ];
  const refusal = peer.room.session.gateOperations(ops, body);
  if (!refusal) harness.apply(peer, ops);
  return refusal;
}

async function separateEdit(
  bob: Peer,
  peers: Peer[],
  before: string[],
  after: string[],
  edit: () => string | null
) {
  const session = bob.room.session;
  await verify(bob, peers, before);
  const group = session.beginUndoGroup();
  try {
    expect(edit()).toBeNull();
  } finally {
    group.end();
  }
  await verify(bob, peers, after);
  expect(session.undo()).toBe(true);
  await verify(bob, peers, before);
  expect(session.redo()).toBe(true);
  await verify(bob, peers, after);
}

test('CC-65: restoring a break changes the index of the next join', async () => {
  const tail = ['F', 'G', 'H', 'Tail'];
  const { alice, bob, pause } = await harness.pair(fixture(['A', 'B', 'C', 'D', 'E', ...tail]));
  pause();
  const carol = await harness.joinDetached(alice, 'carol');
  expect(tryJoin(carol, 0)).toBeNull();
  relay(carol, bob);
  relay(carol, alice);
  expect(tryJoin(bob, 1)).toBeNull();
  expect(carol.room.session.undo()).toBe(true);
  prefix(alice, '!', 7);
  const updated = ['F', 'G', 'H', '!Tail'];
  const calls: (string | null)[] = [];
  bob.ydoc.once('beforeObserverCalls', () => relay(carol, bob));
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    expect(lines(bob)).toEqual(['AB', 'CD', 'E', ...updated]);
    calls.push(tryJoin(bob, 1));
  });
  relay(alice, bob);
  expect(calls).toEqual([wait]);
  await separateEdit(
    bob,
    [alice, carol],
    ['A', 'B', 'CD', 'E', ...updated],
    ['A', 'B', 'CDE', ...updated],
    () => tryJoin(bob, lines(bob).indexOf('CD'))
  );
});

test('CC-65: a queued prefix follows the original paragraph into a join', async () => {
  const doc = fixture(['A', '25 samples', 'Tail']);
  const { alice, bob, pause } = await harness.pair(doc);
  pause();
  const carol = await harness.joinDetached(alice, 'carol');
  expect(tryJoin(bob, 0)).toBeNull();
  relay(bob, alice);
  prefix(alice, '!', 1);
  prefix(carol, '1', 1);
  expect(lines(carol)).toEqual(['A', '125 samples', 'Tail']);
  const calls: (string | null)[] = [];
  bob.ydoc.once('beforeObserverCalls', () => relay(carol, bob));
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    expect(lines(bob)).toEqual(['A125 samples', '!Tail']);
    calls.push(removeTwo(bob));
  });
  relay(alice, bob);
  expect(calls).toEqual([wait]);
  await separateEdit(bob, [alice, carol], ['A125 samples', '!Tail'], ['A15 samples', '!Tail'], () =>
    removeTwo(bob)
  );
});

test('CC-65: an update listener can edit the installed count immediately', async () => {
  const { alice, bob, pause } = await harness.pair(bytes);
  pause();
  prefix(alice, '1');
  const calls: (string | null)[] = [];
  bob.ydoc.once('update', () => {
    expect(lines(bob)[0]).toBe('125 samples');
    calls.push(removeTwo(bob));
  });
  relay(alice, bob);
  expect(calls).toEqual([null]);
  await verify(bob, [alice], ['15 samples', 'River', 'Tail']);
  expect(bob.room.session.undo()).toBe(true);
  await verify(bob, [alice], ['125 samples', 'River', 'Tail']);
  expect(bob.room.session.redo()).toBe(true);
  await verify(bob, [alice], ['15 samples', 'River', 'Tail']);
});

test('CC-65: a store listener can type away from a queued prefix but cannot delete it', async () => {
  const { alice, bob, pause } = await harness.pair(bytes);
  pause();
  const carol = await harness.joinDetached(alice, 'carol');
  prefix(alice, '!', 2);
  prefix(carol, '1');
  bob.ydoc.once('beforeObserverCalls', () => relay(carol, bob));
  const calls: (string | null)[] = [];
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    calls.push(removeTwo(bob));
    prefix(bob, 'x', 2);
  });
  relay(alice, bob);
  expect(calls).toEqual([wait]);
  const peers = [alice, carol];
  const session = bob.room.session;
  const edited = ['125 samples', 'River', 'x!Tail'];
  await verify(bob, peers, edited);
  expect(session.undo()).toBe(true);
  await verify(bob, peers, ['125 samples', 'River', '!Tail']);
  expect(session.undo()).toBe(false);
  expect(session.redo()).toBe(true);
  await verify(bob, peers, edited);
});
