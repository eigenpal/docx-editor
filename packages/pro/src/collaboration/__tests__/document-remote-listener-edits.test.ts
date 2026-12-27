/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Backspace joins two w:p elements (CT_P, ECMA-376 Part 1 §17.3.1.22).
// Keep each w:t (CT_Text, §17.3.3.31) in its w:r (CT_R, §17.3.2.25).
import { afterEach, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { ORIGIN_IDS } from '@docx-editor.dev/core/store';
import { materializedPassCounts } from '../document/materialize-freeze.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import {
  loadPackage,
  packageDigest,
  packageFingerprint,
  saveReopenDigest,
} from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness(
  'queued-editor-joins',
  { offlineEditing: true },
  { alice: 5000, bob: 2000 }
);
type Editor = ReturnType<typeof createDocxEditor>;
const opened: { editor: Editor; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of opened.splice(0)) {
    editor.destroy();
    container.remove();
  }
  harness.cleanup();
});

function open(peer: Peer): Editor {
  peer.detach();
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    fonts: [],
    document: peer.room.document,
    modules: [collaborationModule({ session: peer.room.session })],
  });
  opened.push({ editor, container });
  return editor;
}

function caret(editor: Editor, paragraph: number, offset: number) {
  const paragraphId = editor.surface!.session.paragraphIds()[paragraph]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

function source(lines: string[]) {
  return zipDocument(
    lines.map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('') + '<w:sectPr/>'
  );
}

type Pair = Awaited<ReturnType<typeof harness.pair>>;

function deliver(peers: Pair) {
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
}

async function check(peers: Pair, alice: Editor, bob: Editor, expected: string) {
  deliver(peers);
  for (const editor of [alice, bob]) expect(editor.surface!.session.bodyText()).toBe(expected);
  const fresh = await harness.joinDetached(peers.alice, 'late');
  try {
    const pkg = harness.packageOf(fresh);
    expect(fresh.room.session.status()).toBe('ready');
    for (const peer of [peers.alice, peers.bob]) {
      expect(peer.room.session.status()).toBe('ready');
      expect(peer.room.session.statusSnapshot().lastFailure).toBeUndefined();
    }
    for (const editor of [alice, bob]) {
      const current = editor.surface!.session.currentPackage();
      expect(packageFingerprint(current)).toBe(packageFingerprint(pkg));
      const saved = loadPackage(new Uint8Array(await editor.save()));
      expect(packageDigest(saved)).toEqual(saveReopenDigest(pkg));
    }
  } finally {
    harness.leave(fresh);
  }
}

for (const event of ['change', 'paragraphsChange'] as const) {
  test(`a join from a ${event} listener reaches both editors on reconnect`, async () => {
    const peers = await harness.pair(source(['Seed', 'Red', 'Blue', 'Tail']));
    const alice = open(peers.alice);
    const bob = open(peers.bob);
    peers.pause();
    let calls = 0;
    const stop = bob.on(event, () => {
      stop();
      calls++;
      caret(bob, 2, 0);
      bob.surface!.deleteBackward();
    });
    caret(alice, 0, 4);
    expect(alice.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    deliver(peers);
    expect(calls).toBe(0);
    peers.resume();
    expect(calls).toBe(1);
    // Read immediately. A refresh in a microtask would let the next command use stale positions.
    expect(bob.surface!.session.bodyText()).toBe('Seed!\nRedBlue\nTail');
    await check(peers, alice, bob, 'Seed!\nRedBlue\nTail');
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    await check(peers, alice, bob, 'Seed!\nRed\nBlue\nTail');
    expect(bob.exec({ type: 'redo' }).ok).toBe(true);
    await check(peers, alice, bob, 'Seed!\nRedBlue\nTail');
    caret(alice, 1, 1);
    expect(alice.exec({ type: 'insertText', text: 'a' }).ok).toBe(true);
    deliver(peers);
    caret(bob, 1, 5);
    expect(bob.exec({ type: 'insertText', text: 'b' }).ok).toBe(true);
    await check(peers, alice, bob, 'Seed!\nRaedBblue\nTail');
  });
}

// One incoming update can queue a repair for the same join. A provider callback
// still needs the new w:t offsets (CT_Text, ECMA-376 Part 1 §17.3.3.31).
for (const edit of ['type', 'delete letters', 'delete the prefix']) {
  test(`an update listener can ${edit} after a peer restores a joined paragraph`, async () => {
    const peers = await harness.pair(source(['Seed', 'Red', 'Blue', 'Tail']));
    const alice = open(peers.alice);
    const bob = open(peers.bob);
    peers.pause();
    for (const editor of [alice, bob]) {
      caret(editor, 2, 0);
      editor.surface!.deleteBackward();
    }
    deliver(peers);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    caret(alice, 0, 0);
    expect(alice.exec({ type: 'insertText', text: '##' }).ok).toBe(true);
    deliver(peers);
    const writer = peers.bob.ydoc.clientID;
    let seen = '';
    peers.bob.ydoc.once('update', () => {
      const surface = bob.surface!;
      seen = surface.session.bodyText().split('\n')[0]!;
      if (edit === 'type') {
        caret(bob, 0, seen.length);
        expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
      } else {
        const paragraphId = surface.session.paragraphIds()[0]!;
        const offset = edit === 'delete letters' ? seen.indexOf('Se') : 0;
        surface.setSelection({
          anchor: { paragraphId, offset },
          head: { paragraphId, offset: offset + 2 },
        });
        surface.deleteBackward();
      }
    });
    const group = bob.beginHistoryGroup();
    try {
      send(peers.alice, peers.bob);
    } finally {
      group.end();
    }
    expect(seen).toBe('##Seed');
    const first = edit === 'type' ? '##SeedZ' : edit === 'delete letters' ? '##ed' : 'Seed';
    const expected = first + '\nRedBlue\nTail';
    expect(bob.surface!.session.bodyText()).toBe(expected);
    expect(peers.bob.ydoc.clientID).toBe(writer);
    send(peers.bob, peers.alice);
    await check(peers, alice, bob, expected);
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    send(peers.bob, peers.alice);
    await check(peers, alice, bob, '##Seed\nRedBlue\nTail');
    expect(bob.exec({ type: 'redo' }).ok).toBe(true);
    send(peers.bob, peers.alice);
    await check(peers, alice, bob, expected);
  });
}

for (const event of ['change', 'paragraphsChange'] as const) {
  test(`a ${event} listener can type while a join repair is pending`, async () => {
    const peers = await harness.pair(source(['Seed', 'Red', 'Blue', 'Green', 'Tail']));
    const alice = open(peers.alice);
    const bob = open(peers.bob);
    peers.pause();
    for (const editor of [alice, bob]) {
      caret(editor, 4, 0);
      editor.surface!.deleteBackward();
    }
    deliver(peers);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    caret(alice, 2, 2);
    alice.surface!.deleteBackward();
    caret(alice, 3, 0);
    alice.surface!.deleteBackward();
    deliver(peers);
    const stop = bob.on(event, () => {
      stop();
      caret(bob, 0, 0);
      expect(bob.exec({ type: 'insertText', text: 'abc' }).ok).toBe(true);
    });
    send(peers.alice, peers.bob);
    const expected = 'abcSeed\nRed\nBueGreenTail';
    expect(bob.surface!.session.bodyText()).toBe(expected);
    send(peers.bob, peers.alice);
    await check(peers, alice, bob, expected);
    caret(bob, 0, 6);
    expect(bob.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
    deliver(peers);
    send(peers.bob, peers.alice);
    await check(peers, alice, bob, 'abcSeeXd\nRed\nBueGreenTail');
  });
}

function send(from: Peer, to: Peer) {
  const update = Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc));
  Y.applyUpdate(to.ydoc, update, 'relay');
}

test('three joins during one remote change use incremental reads', async () => {
  const { alice, bob } = await harness.pair(source(['Seed', 'A', 'B', 'C', 'D', 'E', 'F', 'Tail']));
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    for (const at of [1, 2, 3]) {
      joinAt(bob, at);
    }
  });
  const before = materializedPassCounts();
  harness.apply(alice, [
    { op: 'insertText', paragraphId: harness.paragraphIdAt(alice, 0), offset: 4, text: '!' },
  ]);
  const after = materializedPassCounts();
  // One incoming edit, three joins, and at most one refresh for the writer.
  expect(after.full).toBe(before.full);
  expect(after.passes - before.passes).toBeLessThanOrEqual(5);
  harness.expectConverged(alice, bob);
  for (const peer of [alice, bob]) expect(lines(peer)).toEqual(['Seed!', 'AB', 'CD', 'EF', 'Tail']);
});

function lines(peer: Peer) {
  const body = peer.store.bodyStore().part.root.children.find((node) => node.kind === 'body');
  if (!body || body.kind !== 'body') throw new Error('Missing body');
  return body.children.filter((node) => node.kind === 'paragraph').map((node) => nodeText(node));
}

test('a later insert in the same listener keeps the pending join visible', async () => {
  const { alice, bob } = await harness.pair(source(['Seed', 'Red', 'Blue', 'Tail']));
  let calls = 0;
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    calls++;
    joinAt(bob, 1);
    // Typing in an unchanged run does not request its own refresh.
    insert(bob, 2, 4, '?');
  });
  insert(alice, 0, 4, '!');
  expect(calls).toBe(1);
  const expected = ['Seed!', 'RedBlue', 'Tail?'];
  expect(lines(bob)).toEqual(expected);
  expect(lines(alice)).toEqual(expected);
  // A stale reader would target the following paragraph or reject this offset.
  insert(bob, 1, 5, 'x');
  await checkReaders(alice, bob, ['Seed!', 'RedBlxue', 'Tail?']);
});

const joined = 'Seed!\nRedBlue\nGreenGold\nTail\nEnd';
const initial = ['Seed', 'Red', 'Blue', 'Green', 'Gold', 'Tail', 'End'];

test('a listener never sees the two joins roll back during delivery', async () => {
  const peers = await harness.pair(source(initial));
  const alice = open(peers.alice);
  const bob = open(peers.bob);
  const seen: string[] = [];
  peers.pause();
  const stop = bob.on('change', () => {
    seen.push(bob.surface!.session.bodyText());
    if (seen.length !== 1) return;
    for (const at of [2, 3]) {
      caret(bob, at, 0);
      bob.surface!.deleteBackward();
    }
    seen.push(bob.surface!.session.bodyText());
  });
  caret(alice, 0, 4);
  expect(alice.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
  deliver(peers);
  peers.resume();
  stop();
  expect(bob.surface!.session.bodyText()).toBe(joined);
  const first = seen.indexOf(joined);
  expect(first).toBeGreaterThan(0);
  expect(seen.slice(first).every((value) => value === joined)).toBe(true);
  await check(peers, alice, bob, joined);
  caret(bob, 1, 5);
  expect(bob.exec({ type: 'insertText', text: 'K' }).ok).toBe(true);
  await check(peers, alice, bob, joined.replace('RedBlue', 'RedBlKue'));
});

// Use the real port to run a host callback on the settled read. A content-equal
// read does not send an editor change event, but a host can still deliver updates.
for (const action of ['undo', 'receive', 'edit'] as const) {
  test(`the final read after two joins guards a second callback (${action})`, async () => {
    const { alice, bob, pause, resume } = await harness.pair(source(initial));
    const carol = await harness.joinDetached(alice, 'carol');
    insert(carol, 6, 3, '#');
    const update = Y.encodeStateAsUpdate(carol.ydoc, Y.encodeStateVector(bob.ydoc));
    let armed = false;
    let ran = false;
    let undone: boolean | undefined;
    bob.detach();
    const detach = bob.room.session.attach({
      ...bob.port,
      applyRemotePackage(pkg, mutation) {
        if (!armed || ran) return bob.port.applyRemotePackage(pkg, mutation);
        const result = bob.port.applyRemotePackage(pkg, mutation);
        if (lines(bob).join('\n') !== joined) return result;
        ran = true;
        if (action === 'undo') undone = bob.room.session.undo();
        if (action === 'receive') Y.applyUpdate(bob.ydoc, update, 'carol');
        if (action === 'edit') {
          joinAt(bob, 1);
          insert(bob, 3, 1, 'x');
        }
        return result;
      },
    });
    try {
      const stop = bob.store.subscribe((change) => {
        if (change.origin !== ORIGIN_IDS.mutationRemote) return;
        stop();
        joinAt(bob, 1);
        joinAt(bob, 2);
        armed = true;
      });
      pause();
      insert(alice, 0, 4, '!');
      resume();
      expect(ran).toBe(true);
      if (action === 'undo') expect(undone).toBe(false);
      const expected =
        action === 'edit'
          ? 'Seed!\nRedBlueGreenGold\nTail\nExnd'
          : action === 'receive'
            ? joined + '#'
            : joined;
      expect(lines(bob).join('\n')).toBe(expected);
      insert(bob, 1, 5, 'K');
      await checkReaders(alice, bob, expected.replace('RedBlue', 'RedBlKue').split('\n'));
    } finally {
      detach();
    }
  });
}

test('a letter from an offline edit follows both splits after a join', async () => {
  const { alice, bob, pause, resume } = await harness.pair(
    source(['Seed', 'Three', 'Four', 'Tail'])
  );
  pause();
  insert(alice, 2, 4, 'x');
  joinAt(bob, 1);
  resume();
  expect(lines(bob)).toEqual(['Seed', 'ThreeFourx', 'Tail']);
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    for (const offset of [8, 7])
      harness.apply(bob, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(bob, 1), offset },
      ]);
  });
  insert(alice, 0, 4, '!');
  await checkReaders(alice, bob, ['Seed!', 'ThreeFo', 'u', 'rx', 'Tail']);
});

// w:b (CT_OnOff, ECMA-376 Part 1 §17.3.2.1) adds a property to each affected run.
test('a join uses identities created by a previous format in the same listener', async () => {
  const { alice, bob } = await harness.pair(source(['Seed', 'One', 'To', 'ThreeFour', 'Tail']));
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    for (const i of [3, 2])
      harness.apply(bob, [
        {
          op: 'setRunProperties',
          paragraphId: harness.paragraphIdAt(bob, i),
          start: 1,
          end: lines(bob)[i]!.length,
          properties: [{ localName: 'b' }],
        },
      ]);
    joinAt(bob, 1);
  });
  insert(alice, 0, 4, '!');
  await checkReaders(alice, bob, ['Seed!', 'OneTo', 'ThreeFour', 'Tail']);
});

test('a listener cannot write until the port observes its journals', async () => {
  const { alice, bob } = await harness.pair(source(['Seed', 'Red', 'Blue', 'Tail']));
  const session = bob.room.session;
  bob.detach();
  insert(alice, 0, 4, '!');
  const snapshots: string[][] = [];
  const refused: (string | null)[] = [];
  const attached: boolean[] = [];
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    snapshots.push(lines(bob));
    attached.push(session.attached);
    const op = {
      op: 'deleteText' as const,
      paragraphId: harness.paragraphIdAt(bob, 1),
      start: 0,
      end: 2,
    };
    const reason = session.gateOperations([op], { kind: 'body' });
    refused.push(reason);
    if (!reason) harness.apply(bob, [op]);
    if (snapshots.length === 1) insert(alice, 1, 0, 'XY');
  });
  const detach = session.attach(bob.port);
  stop();
  try {
    expect(snapshots).toEqual([
      ['Seed!', 'Red', 'Blue', 'Tail'],
      ['Seed!', 'XYRed', 'Blue', 'Tail'],
    ]);
    expect(attached).toEqual([false, false]);
    expect(refused).toEqual([
      'collaboration-session-not-attached',
      'collaboration-session-not-attached',
    ]);
    expect(session.attached).toBe(true);
    expect(session.canUndo()).toBe(false);
    await checkReaders(alice, bob, ['Seed!', 'XYRed', 'Blue', 'Tail']);
    harness.apply(bob, [
      { op: 'deleteText', paragraphId: harness.paragraphIdAt(bob, 1), start: 2, end: 4 },
    ]);
    await checkReaders(alice, bob, ['Seed!', 'XYd', 'Blue', 'Tail']);
    expect(session.undo()).toBe(true);
    await checkReaders(alice, bob, ['Seed!', 'XYRed', 'Blue', 'Tail']);
    expect(session.redo()).toBe(true);
    await checkReaders(alice, bob, ['Seed!', 'XYd', 'Blue', 'Tail']);
  } finally {
    detach();
  }
});

test('a listener that sends another update on every read stops safely', async () => {
  const { alice, bob } = await harness.pair(source(['Seed', 'Tail']));
  const session = bob.room.session;
  bob.detach();
  insert(alice, 0, 4, '!');
  let sent = 0;
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote || sent === 32) return;
    sent++;
    insert(alice, 1, 0, 'x');
  });
  const detach = session.attach(bob.port);
  stop();
  try {
    // One initial view plus sixteen synchronous refreshes. Keep the last update in the room.
    expect(sent).toBe(17);
    expect(session.statusSnapshot().reason?.code).toBe('remote-apply-failed');
    session.setTransportStatus('ready');
    expect(session.status()).toBe('error');
    expect(session.gateOperations([], { kind: 'body' })).toBe('collaboration-session-not-ready');
    const reopened = await harness.joinDetached(bob, 'fresh');
    expect(lines(reopened)).toEqual(['Seed!', 'x'.repeat(sent) + 'Tail']);
    harness.expectConverged(alice, reopened);
  } finally {
    detach();
  }
});

test('an update listener sees a join from the change listener throughout its edits', async () => {
  const { alice, bob, pause } = await harness.pair(
    source(['Seed', 'Red', 'Blue', 'Green', 'Tail'])
  );
  pause();
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    joinAt(bob, 1);
    insert(bob, 2, 2, 'L');
  });
  const seen: string[][] = [];
  bob.ydoc.once('update', () => {
    seen.push(lines(bob));
    harness.apply(bob, [
      {
        op: 'setRunProperties',
        paragraphId: harness.paragraphIdAt(bob, 2),
        start: 1,
        end: 6,
        properties: [{ localName: 'b' }],
      },
    ]);
    seen.push(lines(bob));
    insert(bob, 0, 1, 'Z');
  });
  insert(alice, 0, 4, '!');
  send(alice, bob);
  const before = ['Seed!', 'RedBlue', 'GrLeen', 'Tail'];
  expect(seen).toEqual([before, before]);
  send(bob, alice);
  await checkReaders(alice, bob, ['SZeed!', 'RedBlue', 'GrLeen', 'Tail']);
});

test('a repair does not show the original paragraph between a split and the next change', async () => {
  const { alice, bob, pause } = await harness.pair(
    source(['Seed', 'Red', 'Blue', 'Green', 'Tail'])
  );
  pause();
  for (const peer of [alice, bob]) joinAt(peer, 2);
  expect(alice.room.session.undo()).toBe(true);
  insert(alice, 1, 3, '!');
  const seen: string[][] = [];
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    seen.push(lines(bob));
    if (seen.length === 1) {
      harness.apply(bob, [
        { op: 'splitParagraph', paragraphId: harness.paragraphIdAt(bob, 0), offset: 3 },
      ]);
    } else if (seen.length === 2) {
      insert(bob, 1, 0, 'L');
    }
  });
  send(alice, bob);
  stop();
  const rest = ['Red!', 'BlueGreen', 'Tail'];
  expect(seen[0]).toEqual(['Seed', ...rest]);
  expect(seen[1]).toEqual(['See', 'd', ...rest]);
  send(bob, alice);
  await checkReaders(alice, bob, ['See', 'Ld', ...rest]);
});

function insert(peer: Peer, index: number, offset: number, text: string) {
  harness.apply(peer, [
    { op: 'insertText', paragraphId: harness.paragraphIdAt(peer, index), offset, text },
  ]);
}

function joinAt(peer: Peer, index: number) {
  harness.apply(peer, [
    {
      op: 'joinParagraphs',
      firstId: harness.paragraphIdAt(peer, index),
      secondId: harness.paragraphIdAt(peer, index + 1),
    },
  ]);
}

async function checkReaders(alice: Peer, bob: Peer, expected: string[]) {
  expect(lines(bob)).toEqual(expected);
  expect(lines(alice)).toEqual(expected);
  const fresh = await harness.joinDetached(bob, 'late');
  const saved = saveReopenDigest(harness.packageOf(fresh));
  for (const peer of [alice, bob, fresh]) {
    expect(lines(peer)).toEqual(expected);
    expect(peer.room.session.status()).toBe('ready');
    expect(peer.room.session.statusSnapshot().lastFailure).toBeUndefined();
    expect(packageDigest(loadPackage(peer.port.save()))).toEqual(saved);
    if (peer !== bob) harness.expectConverged(bob, peer);
  }
}
