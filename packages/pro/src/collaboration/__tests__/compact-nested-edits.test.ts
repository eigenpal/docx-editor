/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A listener of the room or of the editor's document can edit, undo, or receive a change while
// an edit or a remote change is still on its way. Nothing is lost, moved, or shown to only one
// participant: the result is that of the same steps one after the other.
import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import { bindSession, catchUp, RoomBridge, roomFailure } from '../compact/bridge.ts';
import { readCollaborationDocument } from '../document-read.ts';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { collectKind, loadPackage } from './document-support.ts';

const harness = createPeerHarness('compact-nested-1234567890');
afterEach(() => harness.cleanup());

const DOCX = zipDocument(
  ['abc', 'def', 'ghi', 'jkl'].map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')
);

function shown(peer: Peer): string {
  const found: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found.join('|');
}

const saved = (room: Y.Doc): string =>
  collectKind(loadPackage(readCollaborationDocument(room)), 'paragraph')
    .map(nodeText)
    .join('|');

const idAt = (peer: Peer, index: number) => harness.paragraphIdAt(peer, index);
const type = (peer: Peer, text: string, index = 1, offset = 0) =>
  harness.apply(peer, [{ op: 'insertText', paragraphId: idAt(peer, index), offset, text }]);

/** Edits of the second paragraph. */
const EDITS: Record<string, (peer: Peer) => TreeDocOp> = {
  type: (peer) => ({ op: 'insertText', paragraphId: idAt(peer, 1), offset: 0, text: 'Z' }),
  delete: (peer) => ({ op: 'deleteText', paragraphId: idAt(peer, 1), start: 0, end: 1 }),
  split: (peer) => ({ op: 'splitParagraph', paragraphId: idAt(peer, 1), offset: 1 }),
  join: (peer) => ({ op: 'joinParagraphs', firstId: idAt(peer, 1), secondId: idAt(peer, 2) }),
};
const PAIRS = Object.keys(EDITS).flatMap((first) =>
  Object.keys(EDITS).map((second) => [first, second] as const)
);
const edit = (peer: Peer, names: readonly string[]) => {
  for (const name of names) harness.apply(peer, [EDITS[name]!(peer)]);
};

/** Run `run` once, at the next `event`. Returns whether it ran. */
type Listen = (peer: Peer, run: () => void) => () => boolean;
const once = (add: (run: () => void) => () => void, run: () => void): (() => boolean) => {
  let ran = false;
  const stop = add(() => {
    if (ran) return;
    ran = true;
    run();
  });
  return () => {
    stop();
    return ran;
  };
};
const onRoom =
  (event: 'beforeTransaction' | 'update' | 'afterTransactionCleanup'): Listen =>
  ({ ydoc }, run) =>
    once((step) => (ydoc.on(event, step), () => ydoc.off(event, step)), run);
const onStore: Listen = ({ store }, run) => once((step) => store.subscribe(step), run);

const sync = (from: Y.Doc, to: Y.Doc) =>
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'relay');

/** Alice and Bob without a connection, and Carol as a second session of Bob's document. */
async function open() {
  const { alice, bob, pause } = await harness.pair(DOCX);
  pause();
  return { alice, bob, carol: await harness.share(bob, 'carol') };
}

async function expectEverywhere(text: string, first: Peer, ...others: Peer[]): Promise<void> {
  // Before the others answer: a later change would repair a view that lost an edit.
  expect([shown(first), saved(first.ydoc)]).toEqual([text, text]);
  for (const peer of others) {
    sync(first.ydoc, peer.ydoc);
    sync(peer.ydoc, first.ydoc);
  }
  for (const peer of [first, ...others]) {
    expect([shown(peer), saved(peer.ydoc)]).toEqual([text, text]);
    expect(peer.room.session.status()).toBe('ready');
  }
}

describe('a listener edits while a change is on its way', () => {
  /** The text after `before` and the edits, one after the other. */
  async function inOrder(before: (peer: Peer) => void, names: readonly string[]): Promise<string> {
    const { alice } = await open();
    before(alice);
    edit(alice, names);
    return shown(alice);
  }

  const events = {
    'before the room has the first edit': onRoom('beforeTransaction'),
    'when the room sends the first edit': onRoom('update'),
    'after the room has the first edit': onRoom('afterTransactionCleanup'),
  };
  for (const [when, listen] of Object.entries(events)) {
    test(`the same editor, ${when}`, async () => {
      for (const names of PAIRS) {
        const { alice, bob } = await open();
        const ran = listen(alice, () => edit(alice, names));
        type(alice, 'A', 0);
        expect(ran()).toBe(true);
        await expectEverywhere(await inOrder((peer) => type(peer, 'A', 0), names), alice, bob);
        harness.cleanup();
      }
    });
  }

  test('the same editor, while it takes a change from the room', async () => {
    for (const names of PAIRS) {
      const { alice, bob } = await open();
      type(bob, 'B', 0);
      const ran = onStore(alice, () => edit(alice, names));
      sync(bob.ydoc, alice.ydoc);
      expect(ran()).toBe(true);
      await expectEverywhere(await inOrder((peer) => type(peer, 'B', 0), names), alice, bob);
      harness.cleanup();
    }
  });

  test('another editor of the same Yjs document', async () => {
    for (const names of PAIRS) {
      const { alice, bob, carol } = await open();
      const ran = onStore(bob, () => edit(carol, names));
      type(bob, 'B', 0);
      expect(ran()).toBe(true);
      await expectEverywhere(await inOrder((peer) => type(peer, 'B', 0), names), bob, carol, alice);
      harness.cleanup();
    }
  });
});

describe('a listener receives a change while an edit is on its way', () => {
  /** Changes of Bob, one update each, that move the place of what Alice types. */
  function changesOf(bob: Peer, alice: Peer): () => Uint8Array[] {
    // Alice has an edit of Bob in the same paragraph already.
    type(bob, 'B', 1, 1);
    sync(bob.ydoc, alice.ydoc);
    const updates: Uint8Array[] = [];
    bob.ydoc.on('update', (update: Uint8Array) => void updates.push(update));
    const erase = (start: number, index: number) =>
      harness.apply(bob, [
        { op: 'deleteText', paragraphId: idAt(bob, index), start, end: start + 1 },
      ]);
    type(bob, 'BB', 1, 2);
    erase(0, 1);
    erase(2, 3);
    erase(4, 1);
    return () => updates;
  }

  for (const [when, listen, tail] of [
    ['before the room has the edit', onRoom('beforeTransaction'), 'C'],
    ['when the room sends the edit', onRoom('update'), 'C'],
    // This listener runs inside the transaction of the edit, so it does not edit again.
    ['before the session has the edit', onStore, ''],
  ] as const) {
    test(when, async () => {
      const { alice, bob } = await open();
      const updates = changesOf(bob, alice);
      const ran = listen(alice, () => {
        for (const update of updates()) Y.applyUpdate(alice.ydoc, update, 'relay');
        if (tail) type(alice, tail, 1, 5);
      });
      type(alice, 'A', 1, 3);
      expect(ran()).toBe(true);
      await expectEverywhere(`abc|BBBeA${tail}|ghi|jk`, alice, bob);
    });
  }

  test('an undo', async () => {
    const { alice, bob } = await open();
    const updates = changesOf(bob, alice);
    type(alice, 'A', 1, 3);
    const ran = onRoom('update')(alice, () => {
      for (const update of updates()) Y.applyUpdate(alice.ydoc, update, 'relay');
      type(alice, 'C', 1, shown(alice).split('|')[1]!.length);
    });
    expect(alice.room.session.undo()).toBe(true);
    expect(ran()).toBe(true);
    await expectEverywhere('abc|BBBeC|ghi|jk', alice, bob);
  });

  test('an editor that opens the room', async () => {
    const { alice, bob } = await open();
    alice.detach();
    type(bob, 'B', 0);
    sync(bob.ydoc, alice.ydoc);
    type(bob, 'C', 0);
    const ran = onStore(alice, () => sync(bob.ydoc, alice.ydoc));
    alice.room.session.attach(alice.port);
    expect(ran()).toBe(true);
    await expectEverywhere('CBabc|def|ghi|jkl', alice, bob);
  });

  test('an edit that its transaction then refuses', async () => {
    const { alice, bob } = await open();
    type(bob, 'B', 0);
    const result = alice.store.transact({ kind: 'body' }, (context) => {
      context.apply({ op: 'insertText', paragraphId: idAt(alice, 1), offset: 0, text: 'A' });
      sync(bob.ydoc, alice.ydoc);
      context.apply({ op: 'insertText', paragraphId: 'nobody', offset: 0, text: 'A' });
    });
    expect(result.ok).toBe(false);
    await Promise.resolve();
    await expectEverywhere('Babc|def|ghi|jkl', alice, bob);
  });
});

describe('the bridge between the room and a session', () => {
  test('a busy session gets every delete that it missed', async () => {
    const { alice } = await open();
    const { document } = new RoomBridge(alice.ydoc);
    const list = alice.ydoc.getArray<number>('list');
    const held = () => document.getArray('list').toJSON();
    list.push([1, 2, 3]);
    let busy = true;
    bindSession(
      document,
      () => busy,
      () => {}
    );
    list.delete(0);
    list.delete(1);
    expect(held()).toEqual([1, 2, 3]);
    busy = false;
    catchUp(document);
    expect(held()).toEqual([2]);
  });

  test('changes that repair another one reach the room once', async () => {
    const { alice } = await open();
    const { document } = new RoomBridge(alice.ydoc);
    const repairs = document.getMap<string>('repairs');
    let changes = 0;
    alice.ydoc.on('update', () => (changes += 1));
    // Yjs reports the first change before the two that follow it.
    document.once('afterTransaction', () => {
      for (const key of ['b', 'c']) document.transact(() => repairs.set(key, key));
    });
    repairs.set('a', 'a');
    expect(roomFailure(document)).toBeNull();
    expect(alice.ydoc.getMap('repairs').toJSON()).toEqual({ a: 'a', b: 'b', c: 'c' });
    expect(changes).toBe(1);
    repairs.set('d', 'd');
    expect(alice.ydoc.getMap('repairs').get('d')).toBe('d');
  });

  test('the room keeps a change when a host listener throws', async () => {
    const { alice } = await open();
    const { document } = new RoomBridge(alice.ydoc);
    const repairs = document.getMap<string>('repairs');
    const listener = () => {
      throw new Error('host listener');
    };
    alice.ydoc.on('afterTransaction', listener);
    document.once('afterTransaction', () => repairs.set('b', 'b'));
    expect(() => repairs.set('a', 'a')).toThrow('host listener');
    alice.ydoc.off('afterTransaction', listener);
    repairs.set('c', 'c');
    expect(alice.ydoc.getMap('repairs').toJSON()).toEqual({ a: 'a', b: 'b', c: 'c' });
  });
});

describe('undo in a listener', () => {
  test('takes back the edit that the listener heard of', async () => {
    const { alice, bob } = await open();
    type(alice, 'A', 0);
    let undone: boolean | undefined;
    const ran = onRoom('update')(alice, () => (undone = alice.room.session.undo()));
    type(alice, 'Z', 1);
    expect([ran(), undone]).toEqual([true, true]);
    expect(shown(alice)).not.toContain('Z');
    await expectEverywhere(shown(alice), alice, bob);
  });

  test('an error reaches the edit that ran the listener, and the room has that edit', async () => {
    const { alice, bob } = await open();
    type(alice, 'A', 0);
    let transactions = 0;
    const listener = () => {
      transactions += 1;
      if (transactions === 2) throw new Error('host listener');
    };
    const ran = onStore(alice, () => {
      edit(alice, ['split']);
      expect(() => edit(alice, ['type'])).toThrow('host listener');
      edit(alice, ['join']);
    });
    alice.ydoc.on('afterTransaction', listener);
    expect(alice.room.session.undo()).toBe(true);
    alice.ydoc.off('afterTransaction', listener);
    expect(ran()).toBe(true);
    expect(alice.room.session.status()).toBe('ready');
    await expectEverywhere('abc|Zdef|ghi|jkl', alice, bob);
  });

  test('takes back the step before the one that another undo took back', async () => {
    const { alice, bob } = await open();
    type(alice, 'A', 1);
    alice.room.session.beginUndoGroup().end();
    edit(alice, ['split']);
    let undone: boolean | undefined;
    const ran = onRoom('update')(alice, () => (undone = alice.room.session.undo()));
    expect(alice.room.session.undo()).toBe(true);
    expect([ran(), undone]).toEqual([true, true]);
    await expectEverywhere('abc|def|ghi|jkl', alice, bob);
  });

  test('an edit that ends the redo steps does not take back the next one', async () => {
    const { alice, bob } = await open();
    // Yjs clears the redo steps in a transaction of its own, after the first new edit.
    type(bob, 'B', 2, 3);
    bob.room.session.undo();
    type(alice, 'A', 1);
    const ran = onStore(bob, () => {
      type(bob, 'X', 0, 1);
      type(bob, 'Y', 0, 4);
    });
    sync(alice.ydoc, bob.ydoc);
    expect(ran()).toBe(true);
    await expectEverywhere('aXbcY|Adef|ghi|jkl', bob, alice);
  });
});
