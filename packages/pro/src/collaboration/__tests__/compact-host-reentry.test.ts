/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Host code can run before an edit is in shared state: a port that reads the bytes of a picture,
// or a subscriber of the editor's store. What it calls there must not lose the edit.
import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import * as Y from 'yjs';
import { writeOoxmlPackage, type TreeDocOp } from '@docx-editor.dev/core/store';
import { JournalWriter } from '../document-journal-writer.ts';
import { readCollaborationDocument } from '../document-read.ts';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { collectKind, loadPackage } from './document-support.ts';
import { recordsOf } from './room-records-support.ts';

const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (character) => character.charCodeAt(0)
);
const harness = createPeerHarness('compact-reentry-1234567890');
afterEach(() => harness.cleanup());

const DOCX = zipDocument(
  ['abc', 'def'].map((text) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')
);
const shown = (peer: Peer): string => {
  const found: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found.join('|');
};
const savedPackage = ({ ydoc }: Peer) => loadPackage(readCollaborationDocument(ydoc));
const saved = (peer: Peer): string =>
  collectKind(savedPackage(peer), 'paragraph').map(nodeText).join('|');
const media = (pkg: ReturnType<typeof loadPackage>): Uint8Array[] =>
  [...pkg.partBytes].filter(([name]) => name.includes('/media/')).map(([, bytes]) => bytes);
const pictures = (peer: Peer): Uint8Array[] => media(savedPackage(peer));
const everywhere = (peer: Peer): string[] => [shown(peer), saved(peer)];
const sync = (from: Peer, to: Peer) =>
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc), 'relay');
function type(peer: Peer, text: string, index: number): void {
  const paragraphId = harness.paragraphIdAt(peer, index);
  const result = peer.store.transact({ kind: 'body' }, (context) => {
    context.apply({ op: 'insertText', paragraphId, offset: 0, text });
  });
  if (!result.ok) throw new Error(result.reason);
}
/** An edit that one undo takes back alone. */
function typeStep(peer: Peer, text: string, index: number): void {
  const group = peer.room.session.beginUndoGroup();
  type(peer, text, index);
  group.end();
}
async function open() {
  const { alice, bob, pause } = await harness.pair(DOCX);
  pause();
  return { alice, bob };
}
/** Run `listener` once, in the editor's store, before an edit is in shared state. */
function inStore(alice: Peer, listener: () => void): void {
  const stop = alice.store.subscribe(() => {
    stop();
    listener();
  });
}

describe('while a port reads the bytes of a picture', () => {
  /** Alice inserts a picture, and her port calls `host` before it gives the bytes. */
  async function insertPicture(
    alice: Peer,
    host: () => void,
    read: (bytes: Uint8Array | null) => Uint8Array | null = (bytes) => bytes
  ): Promise<void> {
    alice.detach();
    let calls = 0;
    alice.room.session.attach({
      ...alice.port,
      binaryPart: (key: string) => {
        calls += 1;
        if (calls === 1) host();
        return read(
          (alice.port as unknown as { binaryPart(key: string): Uint8Array | null }).binaryPart(key)
        );
      },
    } as typeof alice.port);
    const inserted = await alice.store.insertImage(
      { kind: 'body' },
      {
        paragraphId: harness.paragraphIdAt(alice, 1),
        offset: 0,
        bytes: PNG_1X1,
        mime: 'image/png',
        widthPoints: 12,
        heightPoints: 12,
        decodePort: {
          decode: async () => ({ pixelWidth: 1, pixelHeight: 1, dpiX: 96, dpiY: 96 }),
        },
        expectedPackageRevision: alice.store.packageRevision,
      }
    );
    expect(inserted.ok).toBe(true);
    expect(calls).toBeGreaterThan(0);
  }

  test('an edit goes to the room after the picture', async () => {
    const { alice, bob } = await open();
    await insertPicture(alice, () => {
      type(alice, 'C', 1);
      type(alice, 'D', 0);
    });
    expect(everywhere(alice)).toEqual(['Dabc|Cdef', 'Dabc|Cdef']);
    expect(pictures(alice)).toEqual([PNG_1X1]);
    expect(alice.room.session.status()).toBe('ready');
    sync(alice, bob);
    expect(everywhere(bob)).toEqual(['Dabc|Cdef', 'Dabc|Cdef']);
  });

  test('a change from the room comes after the picture', async () => {
    const { alice, bob } = await open();
    type(bob, 'B', 1);
    await insertPicture(alice, () => sync(bob, alice));
    expect(everywhere(alice)).toEqual(['abc|Bdef', 'abc|Bdef']);
    expect(pictures(alice)).toEqual([PNG_1X1]);
  });

  // The local w:drawing (CT_Drawing, §17.3.3.9) and its bytes can be the only copy.
  for (const queued of [false, true]) {
    test(`a reader error keeps the picture during a remote update (store edit queued: ${queued})`, async () => {
      const { alice, bob } = await open();
      type(bob, 'B', 1);
      if (queued) {
        const stop = alice.port.observePrimitiveJournal(() => {
          stop();
          type(alice, 'C', 1);
        });
      }
      alice.room.session.subscribeStatus((status) => {
        if (status === 'error') throw new Error('status listener');
      });
      const inserted = insertPicture(alice, () => {
        sync(bob, alice);
        throw new Error('reader failed');
      });
      await expect(inserted).rejects.toThrow('reader failed');
      expect(alice.room.session.status()).toBe('error');
      const draft = queued ? 'abc|Cdef' : 'abc|def';
      expect(everywhere(alice)).toEqual([draft, 'abc|Bdef']);
      expect(media(loadPackage(writeOoxmlPackage(alice.store.currentPackage())))).toEqual([
        PNG_1X1,
      ]);
      expect(pictures(alice)).toEqual([]);
      sync(alice, bob);
      expect(everywhere(bob)).toEqual(['abc|Bdef', 'abc|Bdef']);
    });
  }

  test('an error after recording the picture preserves the text still in the queue', async () => {
    const { alice, bob } = await open();
    const inserted = insertPicture(alice, () => {
      type(alice, 'C', 1);
      recordsOf(alice).once('afterTransaction', () => {
        throw new Error('after the write');
      });
    });
    await expect(inserted).rejects.toThrow('after the write');
    type(bob, 'B', 0);
    sync(bob, alice);
    expect(alice.room.session.status()).toBe('error');
    expect(alice.room.session.gateOperations([], { kind: 'body' })).toBe(
      'collaboration-session-not-ready'
    );
    const draft = loadPackage(writeOoxmlPackage(alice.store.currentPackage()));
    expect(media(draft)).toEqual([PNG_1X1]);
    expect(collectKind(draft, 'paragraph').map(nodeText)).toEqual(['abc', 'Cdef']);
  });

  test('a failure in the last queued write keeps the complete local draft', async () => {
    const { alice } = await open();
    const write = spyOn(JournalWriter.prototype, 'applyJournal');
    try {
      await expect(
        insertPicture(alice, () => {
          type(alice, 'C', 1);
          write.mockImplementationOnce(() => {
            throw new Error('last write');
          });
        })
      ).rejects.toThrow('last write');
      expect(alice.room.session.status()).toBe('error');
      expect(alice.room.session.gateOperations([], { kind: 'body' })).toBe(
        'collaboration-session-not-ready'
      );
      const draft = loadPackage(writeOoxmlPackage(alice.store.currentPackage()));
      expect(media(draft)).toEqual([PNG_1X1]);
      expect(collectKind(draft, 'paragraph').map(nodeText)).toEqual(['abc', 'Cdef']);
    } finally {
      write.mockRestore();
    }
  });

  // ECMA-376 Part 1: w:p (CT_P, §17.3.1.22), w:r (CT_R, §17.3.2.25), w:t (CT_Text, §17.3.3.31).
  test('a reader that edits and then throws leaves a recoverable draft', async () => {
    const { alice, bob } = await open();
    const session = alice.room.session;
    const errors: (string | undefined)[] = [];
    session.subscribeStatus((_status, reason) => errors.push(reason));
    const inserted = insertPicture(alice, () => {
      type(alice, 'C', 1);
      throw new Error('reader failed');
    });
    await expect(inserted).rejects.toThrow('reader failed');
    expect(everywhere(alice)).toEqual(['abc|Cdef', 'abc|def']);
    expect(errors).toContain('remote-apply-failed');
    expect(session.gateOperations([], { kind: 'body' })).toBe('collaboration-session-not-ready');
    type(bob, 'B', 1);
    sync(bob, alice);
    session.setTransportStatus('ready');
    expect(session.status()).toBe('error');
    expect(session.undo()).toBe(false);
    expect(session.redo()).toBe(false);
    expect(everywhere(alice)).toEqual(['abc|Cdef', 'abc|Bdef']);
    const reopened = loadPackage(writeOoxmlPackage(alice.store.currentPackage()));
    expect(media(reopened)).toEqual([PNG_1X1]);
    expect(collectKind(reopened, 'paragraph').map(nodeText)).toEqual(['abc', 'Cdef']);
    expect(pictures(alice)).toEqual([]);
    sync(alice, bob);
    expect(everywhere(bob)).toEqual(['abc|Bdef', 'abc|Bdef']);
  });

  test('an undo is refused, and takes back no older edit', async () => {
    const { alice } = await open();
    typeStep(alice, 'A', 0);
    let undone = true;
    await insertPicture(alice, () => {
      undone = alice.room.session.undo();
    });
    expect(undone).toBe(false);
    expect(everywhere(alice)).toEqual(['Aabc|def', 'Aabc|def']);
    expect(alice.room.session.undo()).toBe(true);
    expect(pictures(alice)).toEqual([]);
    expect(everywhere(alice)).toEqual(['Aabc|def', 'Aabc|def']);
  });

  test('a session that ends writes nothing after that', async () => {
    const { alice } = await open();
    await insertPicture(alice, () => {
      type(alice, 'C', 1);
      alice.room.destroy();
    });
    expect(alice.room.session.status()).toBe('destroyed');
    expect(saved(alice)).toBe('abc|def');
    expect(pictures(alice)).toEqual([]);
  });

  test('a refused picture takes back the edit after it, and the next edit stays', async () => {
    const { alice } = await open();
    const failures: (string | undefined)[] = [];
    alice.room.session.subscribeStatus((_status, reason) => failures.push(reason));
    await insertPicture(
      alice,
      () => type(alice, 'C', 1),
      () => null
    );
    expect(failures).toContain('missing-local-blob');
    expect(everywhere(alice)).toEqual(['abc|def', 'abc|def']);
    expect(alice.room.session.status()).toBe('ready');
    type(alice, 'D', 0);
    expect(everywhere(alice)).toEqual(['Dabc|def', 'Dabc|def']);
  });
});

describe('a subscriber of the store, before the edit is in shared state', () => {
  test('gets a change from the room, and both stay', async () => {
    const { alice, bob } = await open();
    type(bob, 'BB', 1);
    inStore(alice, () => sync(bob, alice));
    type(alice, 'A', 1);
    expect(shown(alice)).toBe(saved(alice));
    expect([...saved(alice).split('|')[1]!].sort().join('')).toBe('ABBdef');
    sync(alice, bob);
    expect(everywhere(bob)).toEqual(everywhere(alice));
  });

  test('cannot undo, because the last step is not known', async () => {
    const { alice } = await open();
    typeStep(alice, 'A', 0);
    let undone = true;
    inStore(alice, () => {
      undone = alice.room.session.undo();
    });
    type(alice, 'C', 1);
    expect(undone).toBe(false);
    expect(everywhere(alice)).toEqual(['Aabc|Cdef', 'Aabc|Cdef']);
    expect(alice.room.session.undo()).toBe(true);
    expect(everywhere(alice)).toEqual(['Aabc|def', 'Aabc|def']);
  });
});

describe('a change from the room, during a transaction of the store', () => {
  const typing = (peer: Peer, text: string): TreeDocOp => ({
    op: 'insertText',
    paragraphId: harness.paragraphIdAt(peer, 1),
    offset: 0,
    text,
  });
  const ENDS: Record<string, (alice: Peer, apply: (op: TreeDocOp) => void) => void> = {
    'takes back its edit': (alice, apply) =>
      apply({
        op: 'deleteText',
        paragraphId: harness.paragraphIdAt(alice, 1),
        start: 0,
        end: 1,
      }),
    'is refused': (_alice, apply) =>
      apply({ op: 'insertText', paragraphId: 'nobody', offset: 0, text: 'X' }),
    throws: () => {
      throw new Error('host');
    },
  };
  const savedNow = (peer: Peer): string =>
    collectKind(loadPackage(peer.port.save()), 'paragraph').map(nodeText).join('|');

  for (const [name, end] of Object.entries(ENDS)) {
    test(`is in the editor when the transaction ${name}`, async () => {
      const { alice, bob } = await open();
      type(bob, 'B', 0);
      try {
        alice.store.transact({ kind: 'body' }, (context) => {
          context.apply(typing(alice, 'A'));
          sync(bob, alice);
          end(alice, (op) => context.apply(op));
        });
      } catch (error) {
        expect((error as Error).message).toBe('host');
      }
      // Without a wait: an app can save the document in the same step.
      expect([savedNow(alice), ...everywhere(alice)]).toEqual(Array(3).fill('Babc|def'));
      type(alice, 'C', 1);
      expect(everywhere(alice)).toEqual(['Babc|Cdef', 'Babc|Cdef']);
    });
  }

  /** A transaction of Alice that is refused after an edit, and `during` before that. */
  const refused = (alice: Peer, during: () => void): boolean =>
    alice.store.transact({ kind: 'body' }, (context) => {
      context.apply(typing(alice, 'A'));
      during();
      ENDS['is refused']!(alice, (op) => context.apply(op));
    }).ok;
  /** Attach a port to Alice's session during such a transaction, after a change of the room. */
  function attachDuring(alice: Peer, bob: Peer, port: Peer['port']): void {
    alice.detach();
    type(bob, 'B', 0);
    sync(bob, alice);
    // Another observer, because a store without one records no edit.
    const stop = alice.port.observePrimitiveJournal(() => {});
    refused(alice, () => alice.room.session.attach(port));
    stop();
  }

  test('is in the editor when the transaction ends inside one of another store', async () => {
    const { alice, bob } = await open();
    type(bob, 'B', 0);
    const seen: string[] = [];
    bob.store.transact({ kind: 'body' }, () => {
      refused(alice, () => sync(bob, alice));
      seen.push(savedNow(alice), ...everywhere(alice));
    });
    expect(seen).toEqual(Array(3).fill('Babc|def'));
  });

  for (const place of ['after', 'before'] as const) {
    test(`is in the editor when the transaction ends in an observer of an earlier edit, ${place} the observer of the session`, async () => {
      const { alice, bob } = await open();
      type(bob, 'B', 0);
      const seen: string[] = [];
      if (place === 'before') alice.detach();
      const stop = alice.port.observePrimitiveJournal(() => {
        stop();
        refused(alice, () => sync(bob, alice));
        seen.push(savedNow(alice), ...everywhere(alice));
      });
      if (place === 'before') alice.room.session.attach(alice.port);
      // One more observer, which still waits for the journal of the earlier edit.
      alice.port.observePrimitiveJournal(() => {});
      type(alice, 'C', 1);
      expect(seen).toEqual(Array(3).fill('Babc|Cdef'));
      expect([savedNow(alice), ...everywhere(alice)]).toEqual(seen);
    });
  }

  test('is in an editor that attaches during the transaction', async () => {
    const { alice, bob } = await open();
    attachDuring(alice, bob, alice.port);
    expect([savedNow(alice), ...everywhere(alice)]).toEqual(Array(3).fill('Babc|def'));
  });

  test('is in the editor, also when the app listens for the end and throws', async () => {
    const { alice, bob } = await open();
    type(bob, 'B', 0);
    const uncaught: string[] = [];
    const enqueue = globalThis.queueMicrotask.bind(globalThis);
    const microtasks = spyOn(globalThis, 'queueMicrotask').mockImplementation((task) =>
      enqueue(() => {
        try {
          task();
        } catch (error) {
          uncaught.push((error as Error).message);
        }
      })
    );
    const seen: string[] = [];
    try {
      const ok = refused(alice, () => {
        sync(bob, alice);
        alice.port.afterPendingJournals!(() => {
          throw new Error('host');
        });
        alice.port.afterPendingJournals!(() => seen.push(savedNow(alice)));
      });
      expect([ok, alice.room.session.status()]).toEqual([false, 'ready']);
      await Promise.resolve();
    } finally {
      microtasks.mockRestore();
    }
    expect(uncaught).toEqual(['host']);
    expect([...seen, ...everywhere(alice)]).toEqual(Array(3).fill('Babc|def'));
    expect(alice.room.session.status()).toBe('ready');
  });

  describe('with a port that cannot tell the end of a transaction', () => {
    const plain = (peer: Peer): Peer['port'] => ({ ...peer.port, afterPendingJournals: undefined });

    test('is in the editor in a microtask', async () => {
      const { alice, bob } = await open();
      alice.detach();
      alice.room.session.attach(plain(alice));
      type(bob, 'B', 0);
      refused(alice, () => sync(bob, alice));
      await Promise.resolve();
      expect([savedNow(alice), ...everywhere(alice)]).toEqual(Array(3).fill('Babc|def'));
    });

    test('is in an editor that attaches during the transaction in a microtask', async () => {
      const { alice, bob } = await open();
      attachDuring(alice, bob, plain(alice));
      await Promise.resolve();
      expect([savedNow(alice), ...everywhere(alice)]).toEqual(Array(3).fill('Babc|def'));
    });

    test('comes after an edit that takes longer, and the port is asked only once', async () => {
      const { alice, bob } = await open();
      let asked = 0;
      let busy = true;
      const hasPendingJournals = () => ((asked += 1), busy);
      attachDuring(alice, bob, { ...plain(alice), hasPendingJournals });
      const before = asked;
      await new Promise((resolve) => setTimeout(resolve, 5));
      expect([asked, savedNow(alice)]).toEqual([before + 1, 'abc|def']);
      busy = false;
      type(alice, 'C', 1);
      expect([savedNow(alice), ...everywhere(alice)]).toEqual(Array(3).fill('Babc|Cdef'));
    });
  });
});

// The session catches an error of a subscriber, so these check what they recorded afterwards.
describe('a subscriber of the store, while the editor takes an undo', () => {
  test('has the undo in the room after a flush', async () => {
    const { alice } = await open();
    type(alice, 'A', 0);
    const seen: string[] = [];
    inStore(alice, () => {
      seen.push(saved(alice));
      alice.room.session.flushPendingJournals();
      seen.push(saved(alice));
    });
    expect(alice.room.session.undo()).toBe(true);
    expect(seen).toEqual(['Aabc|def', 'abc|def']);
  });

  test('has the undo in the room after it ends the session', async () => {
    const { alice } = await open();
    type(alice, 'A', 0);
    const seen: string[] = [];
    inStore(alice, () => {
      alice.room.destroy();
      seen.push(saved(alice));
    });
    expect(alice.room.session.undo()).toBe(true);
    expect(seen).toEqual(['abc|def']);
  });

  test('ends the session, also when a listener of the room throws', async () => {
    const { alice } = await open();
    type(alice, 'A', 0);
    alice.ydoc.once('afterTransaction', () => {
      throw new Error('host listener');
    });
    const seen: string[] = [];
    inStore(alice, () => {
      try {
        alice.room.destroy();
      } catch (error) {
        seen.push((error as Error).message);
      }
      seen.push(alice.room.session.status());
    });
    alice.room.session.undo();
    expect(seen).toEqual(['host listener', 'destroyed']);
    expect(saved(alice)).toBe('abc|def');
  });
});

test("a provider sees which changes of the room are its own participant's", async () => {
  const { alice, bob } = await open();
  const seen: boolean[] = [];
  alice.ydoc.on('update', (_update, _origin, _document, { local }) => seen.push(local));
  type(alice, 'A', 0);
  expect(alice.room.session.undo()).toBe(true);
  expect(seen).toEqual([true, true]);
  type(bob, 'B', 1);
  sync(bob, alice);
  expect(seen).toEqual([true, true, false]);
});
