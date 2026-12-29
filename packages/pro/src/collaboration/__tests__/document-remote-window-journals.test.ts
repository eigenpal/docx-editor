/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A journal published while the session installs a remote package must not be dropped.
//
// A `change` subscriber that transacts during a remote install commits locally and publishes
// its journal into the `applyingRemote` window. Dropping it there left the edit on one
// replica — never replicated, never refused, status `ready` — the silent divergence a
// refusal exists to prevent. The session applies those journals before the listener returns.
// The provider sees one update per complete edit, including its history repairs.

import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import {
  ORIGIN_IDS,
  TreePackageStore,
  normalizeParagraphIdentity,
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlPackage,
  type StoryScope,
} from '@docx-editor.dev/core/store';
import {
  createCollaborationDocumentPort,
  type CanonicalPrimitiveJournal,
  type CollaborationDocumentPort,
} from '@docx-editor.dev/core/collaboration/replication';
import { createSession, type DocumentCollaborationHandle } from '../document-session.ts';
import { createDocumentReplica } from '../document-replica.ts';
import { bytesOnRead } from '../document-opening-view.ts';
import { recordsOf } from './room-records-support.ts';
import { collaborationDocx } from './support.ts';
import { nodeText, walk, zipDocument } from './document-peer-support.ts';
import { loadPackage, packageFingerprint } from './document-support.ts';

const DOCUMENT_ID = 'remote-window-room';
const BODY: StoryScope = { kind: 'body' };

interface Peer {
  readonly ydoc: Y.Doc;
  readonly awareness: Awareness;
  readonly room: DocumentCollaborationHandle;
  readonly store: TreePackageStore;
  readonly port: CollaborationDocumentPort;
  readonly detach: () => void;
  readonly emitJournal: (journal: CanonicalPrimitiveJournal) => void;
}

const opened: Peer[] = [];

afterEach(() => {
  for (const peer of opened.splice(0)) {
    peer.room.destroy();
    peer.awareness.destroy();
    peer.ydoc.destroy();
  }
});

async function createPeer(
  name: string,
  host?: Peer,
  ydoc = new Y.Doc(),
  seed?: Uint8Array,
  beforeSession?: (records: Y.Doc) => void
): Promise<Peer> {
  const awareness = new Awareness(ydoc);
  if (host) Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(host.ydoc), 'join');
  const room = await createDocumentReplica(
    {
      ydoc,
      awareness,
      documentId: DOCUMENT_ID,
      identity: { actorId: name, name },
      bootstrap: host
        ? { kind: 'join', timeoutMs: 5_000 }
        : { kind: 'create', document: seed ?? collaborationDocx() },
    },
    (parts) => {
      beforeSession?.(parts.ydoc);
      return createSession(parts);
    },
    bytesOnRead
  );
  const loaded = readOoxmlPackage(room.document);
  if (!loaded.ok) throw new Error(loaded.reason);
  const main = loaded.package.parts.get(loaded.package.mainDocumentPart);
  if (!main) throw new Error('no main part');
  const store = new TreePackageStore(loaded.package, normalizeParagraphIdentity(main));
  const base = createCollaborationDocumentPort(store, { documentId: DOCUMENT_ID });
  // The session's contract is that journals arrive through `observePrimitiveJournal`, so the
  // tap records the listener the session registers instead of adding a test-only port method.
  let tap: ((journal: CanonicalPrimitiveJournal) => void) | null = null;
  const port: CollaborationDocumentPort = {
    ...base,
    observePrimitiveJournal: (listener) => {
      tap = listener;
      return base.observePrimitiveJournal(listener);
    },
  };
  const detach = room.session.attach(port);
  const peer: Peer = {
    detach,
    ydoc,
    awareness,
    room,
    store,
    port,
    emitJournal: (journal) => {
      if (!tap) throw new Error('port is not tapped');
      tap(journal);
    },
  };
  opened.push(peer);
  return peer;
}

function firstParagraphId(store: TreePackageStore): string {
  let found: string | null = null;
  const walk = (node: { kind: string; id: string; children?: readonly unknown[] }): void => {
    if (found) return;
    if (node.kind === 'paragraph') {
      found = node.id;
      return;
    }
    for (const child of node.children ?? []) walk(child as never);
  };
  walk(store.bodyStore().part.root as never);
  if (!found) throw new Error('no paragraph');
  return found;
}

function bodyText(store: TreePackageStore): string {
  const texts: string[] = [];
  const walk = (node: { kind: string; value?: string; children?: readonly unknown[] }): void => {
    if (node.kind === 'textValue' && typeof node.value === 'string') texts.push(node.value);
    for (const child of node.children ?? []) walk(child as never);
  };
  walk(store.bodyStore().part.root as never);
  return texts.join('');
}

function type(peer: Peer, text: string): void {
  const result = peer.store.transact(BODY, (context) => {
    context.apply({
      op: 'insertText',
      paragraphId: firstParagraphId(peer.store),
      offset: 0,
      text,
    });
  });
  if (!result.ok) throw new Error(result.detail ?? result.reason);
  peer.port.flushPendingJournals();
}

function relay(from: Peer, to: Peer): void {
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc, Y.encodeStateVector(to.ydoc)), 'relay');
}

function expectConverged(left: Peer, right: Peer): void {
  expect(packageFingerprint(right.store.currentPackage())).toBe(
    packageFingerprint(left.store.currentPackage())
  );
}

describe('journals published during a remote install', () => {
  test('a change-subscriber edit during a remote install replicates', async () => {
    const alice = await createPeer('alice');
    const bob = await createPeer('bob', alice);
    // Bob reacts to every remote install by writing — the shape a derivation hook has.
    let reacted = false;
    const stop = bob.store.subscribe((change) => {
      if (reacted || change.origin !== ORIGIN_IDS.mutationRemote) return;
      reacted = true;
      type(bob, 'HOOK-');
    });
    try {
      type(alice, 'A');
      relay(alice, bob);
      expect(reacted).toBe(true);
      expect(bodyText(bob.store)).toContain('HOOK-');
      expect(bob.room.session.statusSnapshot().status).toBe('ready');
      // The hook's edit must reach the room. Before the fix it stayed on bob alone.
      relay(bob, alice);
      expect(bodyText(alice.store)).toContain('HOOK-');
      expectConverged(alice, bob);
    } finally {
      stop();
    }
  });

  test('a refusal mid-drain abandons the rest of the held journals', async () => {
    const alice = await createPeer('alice');
    const bob = await createPeer('bob', alice);
    // Two journals land in the remote window: the first refuses (a node shared state does
    // not hold), so the realign must abandon the second — it describes a tree the realign
    // just took back, and pushing it would publish content this author cannot see.
    let reacted = false;
    const stop = bob.store.subscribe((change) => {
      if (reacted || change.origin !== ORIGIN_IDS.mutationRemote) return;
      reacted = true;
      bob.emitJournal({
        effects: [
          {
            kind: 'spliceText',
            logicalId: 'no-such-node',
            utf16Start: 0,
            deleteCount: 0,
            insert: 'X',
          },
        ],
      });
      bob.emitJournal({
        effects: [
          {
            kind: 'spliceText',
            logicalId: 'no-such-node-either',
            utf16Start: 0,
            deleteCount: 0,
            insert: 'Y',
          },
        ],
      });
    });
    try {
      type(alice, 'A');
      relay(alice, bob);
      expect(reacted).toBe(true);
      // One refusal recovers, and the second held journal never applies.
      await Promise.resolve();
      const snapshot = bob.room.session.statusSnapshot();
      expect(snapshot.status).toBe('ready');
      expect(snapshot.lastFailure?.code).toBe('unknown-logical-id');
      relay(bob, alice);
      expectConverged(alice, bob);
      expect(bodyText(alice.store)).not.toContain('X');
      expect(bodyText(alice.store)).not.toContain('Y');
    } finally {
      stop();
    }
  });
});

// Two joins move w:r (CT_R, ECMA-376 Part 1 §17.3.2.25) and w:t
// (CT_Text, §17.3.3.31) across w:p boundaries (CT_P, §17.3.1.22).
function lines(pkg: OoxmlPackage) {
  const result: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
    if (node.kind === 'paragraph') result.push(nodeText(node));
  });
  return result;
}

function join(peer: Peer, at: number) {
  const body = peer.store.bodyStore().part.root.children.find((n) => n.kind === 'body');
  if (body?.kind !== 'body') throw new Error('Missing body');
  const paragraphs = body.children.filter((n) => n.kind === 'paragraph');
  const change = peer.store.transact(BODY, (context) => {
    context.apply({
      op: 'joinParagraphs',
      firstId: paragraphs[at]!.id,
      secondId: paragraphs[at + 1]!.id,
    });
  });
  if (!change.ok) throw new Error(change.detail ?? change.reason);
  peer.port.flushPendingJournals();
}

for (const event of [
  'beforeObserverCalls',
  'afterTransaction',
  'afterTransactionCleanup',
  'update',
  'updateV2',
  'afterAllTransactions',
] as const) {
  // The provider observes both joins after history captured them. An error
  // that stops cleanup blocks the session. Otherwise the entire group survives.
  const stopped = ['afterTransactionCleanup', 'update', 'updateV2'].includes(event);
  for (const at of [1, 2]) {
    test(`an early ${event} error on join ${at} keeps both joins together`, async () => {
      const initial = ['Seed', 'A', 'B', 'C', 'D', 'Tail'];
      const bytes = zipDocument(
        initial.map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join('') + '<w:sectPr/>'
      );
      const alice = await createPeer('alice', undefined, new Y.Doc(), bytes);
      const host = new Y.Doc();
      let remaining = 0;
      const interrupt = (tx: Y.Transaction) => {
        if (tx.local && remaining > 0 && --remaining === 0) throw new Error('interrupted delivery');
      };
      if (event === 'update' || event === 'updateV2')
        host.on(event, (_bytes, _origin, _doc, tx) => interrupt(tx));
      else if (event === 'afterAllTransactions')
        host.on(event, (_doc, transactions) => transactions.forEach(interrupt));
      else host.on(event, interrupt);
      const bob = await createPeer('bob', alice, host);
      const session = bob.room.session;
      const stop = bob.store.subscribe((change) => {
        if (change.origin !== ORIGIN_IDS.mutationRemote) return;
        stop();
        join(bob, 1);
        join(bob, 2);
        remaining = at;
      });
      type(alice, '!');
      const group = session.beginUndoGroup();
      try {
        expect(() => relay(alice, bob)).toThrow('interrupted delivery');
      } finally {
        group.end();
      }
      expect(remaining).toBe(0);
      relay(bob, alice);

      // A stopped provider may never emit an update for a write. Check the bytes too.
      const before = Y.encodeStateAsUpdate(host);
      const writes: Uint8Array[] = [];
      host.on('update', (update) => writes.push(update));
      if (stopped || event === 'afterAllTransactions') {
        expect(session.undo()).toBe(false);
        expect(session.redo()).toBe(false);
      }
      expect(Y.encodeStateAsUpdate(host)).toEqual(before);
      await Promise.resolve();
      expect(session.canUndo()).toBe(!stopped);
      expect(session.canRedo()).toBe(false);
      relay(bob, alice);
      const late = await createPeer('late', alice);
      const joined = ['!Seed', 'AB', 'CD', 'Tail'];
      for (const peer of [alice, bob, late]) {
        const pkg = peer.store.currentPackage();
        expect(lines(pkg)).toEqual(joined);
        expect(lines(loadPackage(writeOoxmlPackage(pkg)))).toEqual(joined);
        expect(peer.room.session.status()).toBe(stopped && peer === bob ? 'error' : 'ready');
        expectConverged(alice, peer);
      }
      expect(writes).toHaveLength(0);
      if (stopped) {
        expect(session.gateOperations([], BODY)).toBe('collaboration-session-not-ready');
        expect(session.undo()).toBe(false);
        expect(session.redo()).toBe(false);
        expect(Y.encodeStateAsUpdate(host)).toEqual(before);
        return;
      }
      expect(session.undo()).toBe(true);
      relay(bob, alice);
      expect(lines(alice.store.currentPackage())).toEqual(['!Seed', ...initial.slice(1)]);
      expect(session.redo()).toBe(true);
      relay(bob, alice);
      expect(lines(alice.store.currentPackage())).toEqual(joined);
      expectConverged(alice, bob);
      type(bob, 'x');
      relay(bob, alice);
      expect(lines(alice.store.currentPackage())).toEqual(['x!Seed', ...joined.slice(1)]);
      expect(session.canUndo()).toBe(true);
      expect(session.undo()).toBe(true);
      expect(session.canUndo()).toBe(true);
      relay(bob, alice);
      expect(lines(alice.store.currentPackage())).toEqual(joined);
      expect(session.redo()).toBe(true);
      relay(bob, alice);
      expect(lines(alice.store.currentPackage())).toEqual(['x!Seed', ...joined.slice(1)]);
      expectConverged(alice, bob);
    });
  }
}

for (const event of ['beforeObserverCalls', 'afterTransaction'] as const) {
  test(`a missed ${event} cannot redo a step from before the missed write`, async () => {
    const alice = await createPeer('alice');
    const host = new Y.Doc();
    let armed = false;
    host.on(event, (tx) => {
      if (!armed || !tx.local) return;
      armed = false;
      throw new Error('interrupted edit');
    });
    const bob = await createPeer('bob', alice, host);
    const session = bob.room.session;
    type(bob, 'first ');
    expect(session.undo()).toBe(true);
    expect(session.canRedo()).toBe(true);
    const stop = bob.store.subscribe((change) => {
      if (change.origin !== ORIGIN_IDS.mutationRemote) return;
      stop();
      type(bob, 'second ');
      armed = true;
    });
    type(alice, 'A');
    expect(() => relay(alice, bob)).toThrow('interrupted edit');
    expect(session.canRedo()).toBe(false);
    expect(session.redo()).toBe(false);
    relay(bob, alice);
    expect(bodyText(bob.store)).toStartWith('second AAlpha');
    expectConverged(alice, bob);
    // The provider error happened after the session recorded the second edit.
    session.beginUndoGroup().end();
    type(bob, 'third ');
    expect(session.canUndo()).toBe(true);
    expect(session.undo()).toBe(true);
    expect(bodyText(bob.store)).toStartWith('second AAlpha');
    expect(session.undo()).toBe(true);
    expect(bodyText(bob.store)).toStartWith('AAlpha');
  });
}

test('a listener that throws after history records the edit keeps the step available', async () => {
  const alice = await createPeer('alice');
  const bob = await createPeer('bob', alice);
  const session = bob.room.session;
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    type(bob, 'local ');
  });
  const fail = (tx: Y.Transaction) => {
    if (!tx.local) return;
    bob.ydoc.off('afterTransaction', fail);
    throw new Error('late error');
  };
  bob.ydoc.on('afterTransaction', fail);
  type(alice, 'A');
  expect(() => relay(alice, bob)).toThrow('late error');
  expect(bodyText(bob.store)).toStartWith('local AAlpha');
  expect(session.canUndo()).toBe(true);
  expect(session.undo()).toBe(true);
  relay(bob, alice);
  expect(bodyText(bob.store)).toStartWith('AAlpha');
  expectConverged(alice, bob);
});

test('a detached editor gets the complete document after interrupted recording', async () => {
  const alice = await createPeer('alice');
  const host = new Y.Doc();
  let armed = false;
  host.on('afterTransaction', (tx) => {
    if (!armed || !tx.local) return;
    armed = false;
    bob.detach();
    throw new Error('interrupted after detach');
  });
  const bob = await createPeer('bob', alice, host);
  const stop = bob.store.subscribe((change) => {
    if (change.origin !== ORIGIN_IDS.mutationRemote) return;
    stop();
    type(bob, 'local ');
    armed = true;
  });
  type(alice, 'A');
  expect(() => relay(alice, bob)).toThrow('interrupted after detach');
  expect(bob.room.session.attached).toBe(false);
  const attach = bob.room.session.attach(bob.port);
  relay(bob, alice);
  expect(bodyText(bob.store)).toStartWith('local AAlpha');
  expectConverged(alice, bob);
  expect(bob.room.session.undo()).toBe(true);
  expect(bodyText(bob.store)).toStartWith('AAlpha');
  attach();
});

for (const event of ['beforeAllTransactions', 'beforeTransaction'] as const) {
  for (const early of [true, false]) {
    test(`a ${event} error preserves the only local copy (registered first: ${early})`, async () => {
      const alice = await createPeer('alice');
      const host = new Y.Doc();
      let armed = false;
      const interrupt = () => {
        if (!armed) return;
        armed = false;
        throw new Error('before the write');
      };
      const bob = await createPeer('bob', alice, host, undefined, (records) => {
        if (early) records.on(event, interrupt);
      });
      if (!early) recordsOf(bob).on(event, interrupt);
      const session = bob.room.session;
      const initial = lines(alice.store.currentPackage());
      const intended = ['draft ' + initial[0], ...initial.slice(1)];
      const room = Y.encodeStateAsUpdate(host);
      armed = true;
      expect(() => type(bob, 'draft ')).toThrow('before the write');
      expect(session.gateOperations([], BODY)).toBe('collaboration-session-not-ready');
      await Promise.resolve();
      session.setTransportStatus('ready');
      expect(session.status()).toBe('error');
      expect(session.undo()).toBe(false);
      expect(session.redo()).toBe(false);
      bob.detach();
      const detach = session.attach(bob.port);
      const saved = writeOoxmlPackage(bob.store.currentPackage());
      expect(lines(loadPackage(saved))).toEqual(intended);
      expect(Y.encodeStateAsUpdate(host)).toEqual(room);
      expect(lines((await createPeer('late', bob)).store.currentPackage())).toEqual(initial);
      detach();
    });
  }
}

for (const operation of ['delivery', 'undo', 'redo'] as const) {
  test(`a provider that stops during ${operation} cannot leave a writable session`, async () => {
    const alice = await createPeer('alice');
    const bob = await createPeer('bob', alice);
    const session = bob.room.session;
    type(bob, 'one ');
    const group = session.beginUndoGroup();
    type(bob, 'two ');
    group.end();
    if (operation === 'redo') expect(session.undo()).toBe(true);
    relay(bob, alice);
    const interrupt = () => {
      bob.ydoc.off('update', interrupt);
      throw new Error('provider stopped');
    };
    bob.ydoc.on('update', interrupt);
    if (operation === 'delivery') type(alice, 'peer ');
    expect(() => (operation === 'delivery' ? relay(alice, bob) : session[operation]())).toThrow(
      'provider stopped'
    );
    const state = Y.encodeStateAsUpdate(bob.ydoc);
    expect(session.undo()).toBe(false);
    expect(session.redo()).toBe(false);
    await Promise.resolve();
    expect(session.status()).toBe('error');
    expect(session.gateOperations([], BODY)).toBe('collaboration-session-not-ready');
    expect(session.canUndo()).toBe(false);
    expect(session.canRedo()).toBe(false);
    expect(Y.encodeStateAsUpdate(bob.ydoc)).toEqual(state);
    const late = await createPeer('late', bob);
    const prefix =
      operation === 'delivery' ? 'peer two one ' : operation === 'undo' ? 'one ' : 'two one ';
    expect(bodyText(late.store)).toStartWith(prefix + 'Alpha');
    expectConverged(late, bob);
  });
}

test('an update listener reads the recorded history before delivery ends', async () => {
  const bob = await createPeer('bob');
  const session = bob.room.session;
  let buttons: boolean[] = [];
  bob.ydoc.on('update', () => {
    buttons = [session.canUndo(), session.canRedo()];
  });
  type(bob, 'text ');
  expect(buttons).toEqual([true, false]);
  expect(session.undo()).toBe(true);
  expect(buttons).toEqual([false, true]);
  expect(session.redo()).toBe(true);
  expect(buttons).toEqual([true, false]);
});

test('a private history observer can read a step but cannot run it inside an update', async () => {
  const bob = await createPeer('bob');
  const session = bob.room.session;
  let during: boolean[] = [];
  const tryUndo = () => {
    recordsOf(bob).off('update', tryUndo);
    during = [session.canUndo(), session.undo(), session.redo()];
  };
  recordsOf(bob).on('update', tryUndo);
  type(bob, 'local ');
  expect(during).toEqual([true, false, false]);
  expect(bodyText(bob.store)).toStartWith('local Alpha');
  expect(session.undo()).toBe(true);
  expect(bodyText(bob.store)).toStartWith('Alpha');
});

for (const incoming of [true, false]) {
  test(`an interrupted ${incoming ? 'remote update' : 'Undo'} refreshes the local view`, async () => {
    const alice = await createPeer('alice');
    const host = new Y.Doc();
    let armed = false;
    host.on('afterTransaction', () => {
      if (!armed) return;
      armed = false;
      throw new Error('missed observer');
    });
    const bob = await createPeer('bob', alice, host);
    const session = bob.room.session;
    type(bob, 'local ');
    relay(bob, alice);
    if (incoming) type(alice, 'peer ');
    armed = true;
    expect(() => (incoming ? relay(alice, bob) : session.undo())).toThrow('missed observer');
    relay(bob, alice);
    expect(session.status()).toBe('ready');
    expect(bodyText(bob.store)).toStartWith(incoming ? 'peer local Alpha' : 'Alpha');
    expectConverged(alice, bob);
    expect(session.canUndo()).toBe(incoming);
    expect(session.canRedo()).toBe(!incoming);
  });
}

for (const action of ['undo', 'redo'] as const) {
  for (const early of [true, false]) {
    for (const edit of ['replace', 'join']) {
      test(`undo a later ${edit} after an ${early ? 'early' : 'late'} error during ${action}`, async () => {
        const bytes = zipDocument(
          '<w:p><w:r><w:t>Tail</w:t></w:r></w:p><w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p><w:sectPr/>'
        );
        const alice = await createPeer('alice', undefined, new Y.Doc(), bytes);
        const host = new Y.Doc();
        let armed = false;
        const interrupt = (tx: Y.Transaction) => {
          if (!armed || !(tx.origin instanceof Y.UndoManager)) return;
          armed = false;
          throw new Error('history interrupted');
        };
        if (early) host.on('afterTransaction', interrupt);
        const bob = await createPeer('bob', alice, host);
        if (!early) host.on('afterTransaction', interrupt);
        const session = bob.room.session;
        type(bob, 'x');
        if (action === 'redo') expect(session.undo()).toBe(true);
        relay(bob, alice);
        armed = true;
        expect(() => session[action]()).toThrow('history interrupted');
        await Promise.resolve();
        const title = action === 'undo' ? 'Tail' : 'xTail';
        const original = [title, 'A', 'B'];
        expect(session.status()).toBe('ready');
        expect(lines(bob.store.currentPackage())).toEqual(original);

        const group = session.beginUndoGroup();
        try {
          if (edit === 'join') join(bob, 1);
          else {
            const paragraphId = firstParagraphId(bob.store);
            const result = bob.store.transact(BODY, (context) => {
              context.apply({ op: 'deleteText', paragraphId, start: 0, end: title.length });
              context.apply({ op: 'insertText', paragraphId, offset: 0, text: 'NEW' });
            });
            expect(result.ok).toBe(true);
            bob.port.flushPendingJournals();
          }
        } finally {
          group.end();
        }
        const edited = edit === 'join' ? [title, 'AB'] : ['NEW', 'A', 'B'];
        const verify = async (phase: string, expected: string[]) => {
          relay(bob, alice);
          const late = await createPeer(phase, alice);
          for (const peer of [alice, bob, late]) {
            const pkg = peer.store.currentPackage();
            expect(lines(pkg)).toEqual(expected);
            expect(lines(loadPackage(writeOoxmlPackage(pkg)))).toEqual(expected);
          }
        };
        await verify('edited', edited);
        expect(session.undo()).toBe(true);
        await verify('undone', original);
        expect(session.redo()).toBe(true);
        await verify('redone', edited);
      });
    }
  }
}

// The history step restores the text and a second transaction records which
// copies to show. A host can interrupt either one. All readers must keep
// w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) in the same order.
for (const event of ['beforeObserverCalls', 'afterTransaction'] as const) {
  for (const early of [true, false]) {
    for (const direction of ['undo', 'redo'] as const) {
      for (const edit of ['type', 'delete', 'replace'] as const) {
        for (const at of [1, 2]) {
          test(`${early ? 'early' : 'late'} ${event} at write ${at} of ${direction} for ${edit}`, async () => {
            const bytes = zipDocument('<w:p><w:r><w:t>Tail</w:t></w:r></w:p><w:sectPr/>');
            const alice = await createPeer('alice', undefined, new Y.Doc(), bytes);
            const host = new Y.Doc();
            let remaining = 0;
            const interrupt = () => {
              if (remaining > 0 && --remaining === 0) throw new Error('interrupted history');
            };
            // The pop and its repairs are distinct writes to the expanded records.
            // The provider observes one update after the complete undo or redo.
            const bob = await createPeer('bob', alice, host, undefined, (records) => {
              if (early) records.on(event, interrupt);
            });
            if (!early) recordsOf(bob).on(event, interrupt);
            const session = bob.room.session;
            const id = firstParagraphId(bob.store);
            const result = bob.store.transact(BODY, (context) => {
              if (edit !== 'type') {
                context.apply({
                  op: 'deleteText',
                  paragraphId: id,
                  start: 0,
                  end: edit === 'delete' ? 2 : 4,
                });
              }
              if (edit !== 'delete') {
                context.apply({
                  op: 'insertText',
                  paragraphId: id,
                  offset: edit === 'type' ? 4 : 0,
                  text: edit === 'type' ? 'Z' : 'NEW',
                });
              }
            });
            expect(result.ok).toBe(true);
            bob.port.flushPendingJournals();
            const edited = { type: 'TailZ', delete: 'il', replace: 'NEW' }[edit];
            expect(lines(bob.store.currentPackage())).toEqual([edited]);
            if (direction === 'redo') expect(session.undo()).toBe(true);
            relay(bob, alice);
            remaining = at;
            expect(() => session[direction]()).toThrow('interrupted history');
            expect(remaining).toBe(0);
            await Promise.resolve();
            const verify = async (name: string, expected: string) => {
              relay(bob, alice);
              const fresh = await createPeer(name, alice);
              for (const peer of [bob, alice, fresh]) {
                const pkg = peer.store.currentPackage();
                expect(peer.room.session.status()).toBe('ready');
                expect(lines(pkg)).toEqual([expected]);
                expect(lines(loadPackage(writeOoxmlPackage(pkg)))).toEqual([expected]);
              }
            };
            const wanted = direction === 'undo' ? 'Tail' : edited;
            await verify('interrupted', wanted);
            const reverse = direction === 'undo' ? 'redo' : 'undo';
            const recorded = at === 2 || (!early && event === 'afterTransaction');
            const before = Y.encodeStateAsUpdate(host);
            expect(session[reverse]()).toBe(recorded);
            if (recorded) {
              await verify('reverse', direction === 'redo' ? 'Tail' : edited);
              expect(session[direction]()).toBe(true);
              await verify('repeat', wanted);
            } else {
              expect(Y.encodeStateAsUpdate(host)).toEqual(before);
            }
            const typed = bob.store.transact(BODY, (context) => {
              context.apply({
                op: 'insertText',
                paragraphId: firstParagraphId(bob.store),
                offset: wanted.length,
                text: '!',
              });
            });
            expect(typed.ok).toBe(true);
            bob.port.flushPendingJournals();
            await verify('continued', wanted + '!');
          });
        }
      }
    }
  }
}

// An interrupted Redo must not leave w:t (CT_Text, §17.3.3.31) hidden from
// a full-state recovery, even when there is no update for the text repair.
for (const event of ['beforeAllTransactions', 'beforeTransaction', 'update'] as const) {
  for (const early of [true, false]) {
    test(`a stopped ${early ? 'early' : 'late'} ${event} keeps the replacement recoverable`, async () => {
      const bytes = zipDocument('<w:p><w:r><w:t>Tail</w:t></w:r></w:p><w:sectPr/>');
      const alice = await createPeer('alice', undefined, new Y.Doc(), bytes);
      const host = new Y.Doc();
      let remaining = 0;
      const interrupt = () => {
        if (remaining > 0 && --remaining === 0) throw new Error('stopped during redo');
      };
      const bob = await createPeer('bob', alice, host, undefined, (records) => {
        if (early) records.on(event, interrupt);
      });
      if (!early) recordsOf(bob).on(event, interrupt);
      const session = bob.room.session;
      const paragraphId = firstParagraphId(bob.store);
      const written = bob.store.transact(BODY, (context) => {
        context.apply({ op: 'deleteText', paragraphId, start: 0, end: 4 });
        context.apply({ op: 'insertText', paragraphId, offset: 0, text: 'NEW' });
      });
      expect(written.ok).toBe(true);
      bob.port.flushPendingJournals();
      expect(session.undo()).toBe(true);
      relay(bob, alice);
      expect(lines(alice.store.currentPackage())).toEqual(['Tail']);
      // Stop cleanup of the pop or stop the repair before its callback.
      remaining = event === 'update' ? 1 : 2;
      expect(() => session.redo()).toThrow('stopped during redo');
      expect(remaining).toBe(0);
      const bytesAfter = Y.encodeStateAsUpdate(host);
      expect(session.undo()).toBe(false);
      expect(session.redo()).toBe(false);
      await Promise.resolve();
      expect(session.status()).toBe('error');
      expect(session.gateOperations([], BODY)).toBe('collaboration-session-not-ready');
      expect(Y.encodeStateAsUpdate(host)).toEqual(bytesAfter);
      relay(bob, alice);
      const recovered = await createPeer('recovered', bob);
      for (const peer of [bob, alice, recovered]) {
        const pkg = peer.store.currentPackage();
        expect(lines(pkg), peer === bob ? 'bob' : peer === alice ? 'alice' : 'recovered').toEqual([
          'NEW',
        ]);
        expect(lines(loadPackage(writeOoxmlPackage(pkg)))).toEqual(['NEW']);
      }
      type(recovered, 'next ');
      relay(recovered, alice);
      expect(lines(alice.store.currentPackage())).toEqual(['next NEW']);
    });
  }
}

test('a missed grouped Undo stops before the preceding step', async () => {
  const bytes = zipDocument(
    ['A', 'B', 'C', 'D'].map((t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`).join('') +
      '<w:sectPr/>'
  );
  const alice = await createPeer('alice', undefined, new Y.Doc(), bytes);
  const host = new Y.Doc();
  let armed = false;
  const watch = (records: Y.Doc) =>
    records.on('afterTransaction', (tx) => {
      if (armed && tx.origin instanceof Y.UndoManager) {
        armed = false;
        throw new Error('interrupted group');
      }
    });
  const bob = await createPeer('bob', alice, host, undefined, watch);
  type(bob, 'older ');
  const session = bob.room.session;
  const group = session.beginUndoGroup();
  try {
    join(bob, 0);
    join(bob, 1);
  } finally {
    group.end();
  }
  relay(bob, alice);
  armed = true;
  expect(() => session.undo()).toThrow('interrupted group');
  await Promise.resolve();
  const before = Y.encodeStateAsUpdate(host);
  expect(session.canUndo()).toBe(false);
  expect(session.undo()).toBe(false);
  expect(session.redo()).toBe(false);
  expect(Y.encodeStateAsUpdate(host)).toEqual(before);
  relay(bob, alice);
  const fresh = await createPeer('fresh', alice);
  for (const peer of [bob, alice, fresh]) {
    const pkg = peer.store.currentPackage();
    expect(lines(pkg)).toEqual(['older A', 'B', 'C', 'D']);
    expect(lines(loadPackage(writeOoxmlPackage(pkg)))).toEqual(['older A', 'B', 'C', 'D']);
  }
});

test('an earlier listener can stop delivery before the session sees the transaction', async () => {
  const alice = await createPeer('alice');
  const host = new Y.Doc();
  let armed = false;
  host.on('beforeAllTransactions', () => {
    if (!armed) return;
    armed = false;
    throw new Error('delivery never started');
  });
  const bob = await createPeer('bob', alice, host);
  const session = bob.room.session;
  type(bob, 'local ');
  relay(bob, alice);
  type(alice, 'remote ');
  const original = Y.encodeStateAsUpdate(host);
  armed = true;
  expect(() => relay(alice, bob)).toThrow('delivery never started');
  expect(session.undo()).toBe(false);
  expect(session.gateOperations([], BODY)).toBe('collaboration-session-not-ready');
  await Promise.resolve();
  expect(session.status()).toBe('error');
  expect(Y.encodeStateAsUpdate(host)).toEqual(original);
  expect(bodyText(bob.store)).toStartWith('local Alpha');
  expect(bodyText(alice.store)).toStartWith('remote local Alpha');
  expectConverged(bob, await createPeer('late', bob));
});

for (const early of [true, false])
  for (const event of [
    'beforeAllTransactions',
    'beforeTransaction',
    'afterTransactionCleanup',
    'update',
    'updateV2',
  ] as const) {
    test(`a ${early ? 'first' : 'last'} provider error in ${event} stops a second write immediately`, async () => {
      const host = new Y.Doc();
      let armed = false;
      const interrupt = () => {
        if (!armed) return;
        armed = false;
        throw new Error('interrupted local delivery');
      };
      if (early) host.on(event, interrupt);
      const bob = await createPeer('bob', undefined, host);
      if (!early) host.on(event, interrupt);
      const session = bob.room.session;
      armed = true;
      expect(() => type(bob, 'saved ')).toThrow('interrupted local delivery');
      const before = Y.encodeStateAsUpdate(host);
      expect(session.gateOperations([], BODY)).toBe('collaboration-session-not-ready');
      expect(session.undo()).toBe(false);
      expect(session.redo()).toBe(false);
      expect(Y.encodeStateAsUpdate(host)).toEqual(before);
      await Promise.resolve();
      expect(session.status()).toBe('error');
      const fresh = await createPeer('fresh', bob);
      expect(bodyText(fresh.store)).toStartWith('saved Alpha');
      expectConverged(bob, fresh);
    });
  }
