/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A listener edits while another change is on its way, and then something ends: the session, the
// connection, the attachment of the editor, an undo group, or the listener itself, with an
// error. The session accepted the edits before that, so they reach the room. They also go to
// the text that the author saw, whatever shared state calls it by then.
import { afterEach, describe, expect, test } from 'bun:test';
import * as Y from 'yjs';
import type { CanonicalPrimitiveJournal } from '@docx-editor.dev/core/collaboration/replication';
import type { TreeDocOp } from '@docx-editor.dev/core/store';
import { readCollaborationDocument } from '../document-read.ts';
import { typedInsertsWritten } from '../document/paragraph-text-typing.ts';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { collectKind, loadPackage } from './document-support.ts';

const PNG_1X1 = Uint8Array.from(
  atob(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='
  ),
  (character) => character.charCodeAt(0)
);

// Without offline editing, a session that is not connected takes no edit.
const harness = createPeerHarness('compact-endings-1234567890', { offlineEditing: false });
afterEach(() => harness.cleanup());

const docx = (...texts: string[]) =>
  zipDocument(
    texts
      .map(
        (text) => `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`
      )
      .join('')
  );
const DOCX = docx('abc', 'def');

function shown(peer: Peer): string {
  const found: string[] = [];
  walk(peer.store.bodyStore().part.root, (node) => {
    if (node.kind === 'paragraph') found.push(nodeText(node));
  });
  return found.join('|');
}
const saved = ({ ydoc }: Peer): string =>
  collectKind(loadPackage(readCollaborationDocument(ydoc)), 'paragraph')
    .map(nodeText)
    .join('|');
const everywhere = (peer: Peer): string[] => [shown(peer), saved(peer)];

/** Edit as an editor does: without a flush, which would hide an edit that waits. */
function edit(peer: Peer, ...ops: readonly TreeDocOp[]): void {
  const result = peer.store.transact({ kind: 'body' }, (context) => {
    for (const op of ops) context.apply(op);
  });
  if (!result.ok) throw new Error(result.reason);
}
const type = (peer: Peer, text: string, index: number) =>
  edit(peer, {
    op: 'insertText',
    paragraphId: harness.paragraphIdAt(peer, index),
    offset: 0,
    text,
  });
const sync = (from: Peer, to: Peer) =>
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc), 'relay');
const listenersOf = ({ ydoc }: Peer): number =>
  [...ydoc._observers.values()].reduce((sum, set) => sum + set.size, 0);
/** Observers of the shared types in the session's own document. */
const ownObserversOf = ({ room }: Peer): number =>
  [...(room.session as unknown as { ydoc: Y.Doc }).ydoc.share.values()].reduce(
    (sum, { _eH, _dEH }) => sum + _eH.l.length + _dEH.l.length,
    0
  );

type Listener = (journal: CanonicalPrimitiveJournal) => void;
/** Attach the editor again, with a host in the way of its journals. */
function attachThrough(
  { detach, room, port }: Peer,
  pass: (journal: CanonicalPrimitiveJournal, on: Listener) => void
): void {
  detach();
  room.session.attach({
    ...port,
    observePrimitiveJournal: (on) => port.observePrimitiveJournal((journal) => pass(journal, on)),
  });
}
/** A journal that names a paragraph nobody has, which the session refuses. */
const UNKNOWN: CanonicalPrimitiveJournal = {
  effects: [
    { kind: 'spliceText', logicalId: 'nobody', utf16Start: 0, deleteCount: 0, insert: 'X' },
  ],
};

async function open(bytes = DOCX) {
  const { alice, bob, pause } = await harness.pair(bytes);
  pause();
  return { alice, bob };
}

/** Run `listener` once, during a change of Alice or during one that she receives. */
type During = (alice: Peer, bob: Peer, listener: () => void) => void;
const once = (alice: Peer, listener: () => void) => alice.ydoc.once('afterTransaction', listener);
const CHANGES: Record<string, { readonly run: During; readonly first: string }> = {
  'an edit': {
    first: 'Aabc',
    run: (alice, _bob, listener) => {
      once(alice, listener);
      type(alice, 'A', 0);
    },
  },
  'an undo': {
    first: 'abc',
    run: (alice, _bob, listener) => {
      type(alice, 'A', 0);
      once(alice, listener);
      expect(alice.room.session.undo()).toBe(true);
    },
  },
  'the update of the editor in an undo': {
    first: 'abc',
    run: (alice, _bob, listener) => {
      type(alice, 'A', 0);
      const stop = alice.store.subscribe(() => {
        stop();
        listener();
      });
      expect(alice.room.session.undo()).toBe(true);
    },
  },
  'a redo': {
    first: 'Aabc',
    run: (alice, _bob, listener) => {
      type(alice, 'A', 0);
      alice.room.session.undo();
      once(alice, listener);
      expect(alice.room.session.redo()).toBe(true);
    },
  },
  'a change from the room': {
    first: 'Babc',
    run: (alice, bob, listener) => {
      type(bob, 'B', 0);
      const stop = alice.store.subscribe(() => {
        stop();
        listener();
      });
      sync(bob, alice);
    },
  },
};

/** The session catches an error of a subscriber, so report what a listener throws at the end. */
const reporting =
  (run: During): During =>
  (alice, bob, listener) => {
    const results: { readonly error?: unknown }[] = [];
    run(alice, bob, () => {
      try {
        listener();
        results.push({});
      } catch (error) {
        results.push({ error });
      }
    });
    for (const result of results) if ('error' in result) throw result.error;
    expect(results).toHaveLength(1);
  };
const DURING = Object.fromEntries(
  Object.entries(CHANGES).map(([name, { run, first }]) => [name, { first, run: reporting(run) }])
);

/** What the listener does after its edits, and the status of the session at the end. */
const ENDINGS: Record<string, readonly [end: (alice: Peer) => void, status: string]> = {
  'destroys the session': [({ room }) => room.destroy(), 'destroyed'],
  'reports a disconnect': [({ room }) => room.session.setTransportStatus('disconnected'), 'ready'],
  'reports a transport error': [({ room }) => room.session.setTransportStatus('error'), 'error'],
  'detaches the editor': [({ detach }) => detach(), 'ready'],
  'attaches the editor again': [
    ({ detach, room, port }) => {
      detach();
      room.session.attach(port);
    },
    'ready',
  ],
};

for (const [change, { run, first }] of Object.entries(DURING)) {
  describe(`a listener edits during ${change}`, () => {
    const text = `${first}|DCdef`;

    for (const [ending, [end, status]] of Object.entries(ENDINGS)) {
      test(`and ${ending}`, async () => {
        const { alice, bob } = await open();
        run(alice, bob, () => {
          type(alice, 'C', 1);
          type(alice, 'D', 1);
          expect(everywhere(alice)).toEqual([text, text]);
          end(alice);
          // A host can save or release the room as soon as the session ended.
          expect(saved(alice)).toBe(text);
        });
        // Before any other change, which could repair one of the two.
        expect(everywhere(alice)).toEqual([text, text]);
        if (ending === 'reports a disconnect') {
          expect(alice.room.session.status()).toBe('disconnected');
          alice.room.session.setTransportStatus('ready');
        }
        expect(alice.room.session.status() as string).toBe(status);
        sync(alice, bob);
        expect(everywhere(bob)).toEqual([text, text]);
        if (status !== 'ready') return;
        type(bob, 'E', 1);
        sync(bob, alice);
        expect(saved(alice)).toBe(`${first}|EDCdef`);
      });
    }

    test('and mounts another editor, which edits what it shows', async () => {
      const { alice, bob } = await open();
      let next = alice;
      run(alice, bob, () => {
        type(alice, 'C', 1);
        next = harness.replaceEditor(alice);
        expect(shown(next)).toBe(`${first}|Cdef`);
        const paragraphId = harness.paragraphIdAt(next, 1);
        edit(next, { op: 'deleteText', paragraphId, start: 1, end: 2 });
        edit(next, { op: 'insertText', paragraphId, offset: 1, text: 'Z' });
      });
      expect(everywhere(next)).toEqual([`${first}|CZef`, `${first}|CZef`]);
      sync(next, bob);
      expect(everywhere(bob)).toEqual([`${first}|CZef`, `${first}|CZef`]);
    });

    test('and takes back its edit, and writes it again', async () => {
      const { alice, bob } = await open();
      const { session } = alice.room;
      run(alice, bob, () => {
        const group = session.beginUndoGroup();
        type(alice, 'C', 1);
        group.end();
        expect(session.undo()).toBe(true);
        expect(everywhere(alice)).toEqual([`${first}|def`, `${first}|def`]);
        expect(session.redo()).toBe(true);
        expect(everywhere(alice)).toEqual([`${first}|Cdef`, `${first}|Cdef`]);
      });
      expect(everywhere(alice)).toEqual([`${first}|Cdef`, `${first}|Cdef`]);
      sync(alice, bob);
      expect(everywhere(bob)).toEqual([`${first}|Cdef`, `${first}|Cdef`]);
    });

    test('and opens an undo group, which holds only the edits after it', async () => {
      const { alice, bob } = await open();
      const { session } = alice.room;
      let end = (): void => {};
      run(alice, bob, () => {
        type(alice, 'C', 1);
        const group = session.beginUndoGroup();
        end = () => group.end();
        type(alice, 'D', 1);
      });
      end();
      expect(session.undo()).toBe(true);
      expect(everywhere(alice)).toEqual([`${first}|Cdef`, `${first}|Cdef`]);
      expect(session.undo()).toBe(true);
      expect(shown(alice)).toEndWith('|def');
    });

    test('splits a paragraph, and destroys the session', async () => {
      const { alice, bob } = await open();
      const id = (index: number) => harness.paragraphIdAt(alice, index);
      run(alice, bob, () => {
        edit(alice, { op: 'splitParagraph', paragraphId: id(1), offset: 1 });
        type(alice, 'C', 2);
        edit(alice, { op: 'splitParagraph', paragraphId: id(2), offset: 2 });
        edit(alice, { op: 'joinParagraphs', firstId: id(1), secondId: id(2) });
        type(alice, 'D', 2);
        alice.room.destroy();
      });
      expect(everywhere(alice)).toEqual([`${first}|dCe|Df`, `${first}|dCe|Df`]);
      sync(alice, bob);
      expect(everywhere(bob)).toEqual([`${first}|dCe|Df`, `${first}|dCe|Df`]);
    });

    test('types where it split a paragraph, and destroys the session', async () => {
      const { alice, bob } = await open();
      const paragraphId = harness.paragraphIdAt(alice, 1);
      run(alice, bob, () => {
        edit(alice, { op: 'splitParagraph', paragraphId, offset: 2 });
        edit(alice, { op: 'insertText', paragraphId, offset: 2, text: 'X' });
        alice.room.destroy();
      });
      expect(saved(alice)).toBe(`${first}|deX|f`);
      sync(alice, bob);
      expect(everywhere(bob)).toEqual([`${first}|deX|f`, `${first}|deX|f`]);
    });

    test('and each edit is an undo group', async () => {
      const { alice, bob } = await open();
      const { session } = alice.room;
      run(alice, bob, () => {
        for (const typed of ['C', 'D']) {
          const group = session.beginUndoGroup();
          type(alice, typed, 1);
          type(alice, typed, 1);
          group.end();
        }
      });
      expect(everywhere(alice)).toEqual([`${first}|DDCCdef`, `${first}|DDCCdef`]);
      expect(session.undo()).toBe(true);
      expect(everywhere(alice)).toEqual([`${first}|CCdef`, `${first}|CCdef`]);
      expect(session.undo()).toBe(true);
      expect(everywhere(alice)).toEqual([`${first}|def`, `${first}|def`]);
      expect(session.redo()).toBe(true);
      expect(everywhere(alice)).toEqual([`${first}|CCdef`, `${first}|CCdef`]);
    });
  });
}

test('a session that ends in a listener takes no edit after that', async () => {
  const { alice, bob } = await open();
  DURING['an undo']!.run(alice, bob, () => {
    type(alice, 'C', 1);
    alice.room.destroy();
    expect(alice.room.session.status()).toBe('destroyed');
    expect(alice.room.session.gateOperations([], { kind: 'body' })).toBe(
      'collaboration-session-destroyed'
    );
    type(alice, 'D', 1);
  });
  expect(saved(alice)).toBe('abc|Cdef');
});

test('a session gives its own listeners back, wherever it ends', async () => {
  const listeners = async (end: (alice: Peer, bob: Peer) => void): Promise<number> => {
    const { alice, bob } = await open();
    expect(ownObserversOf(alice)).toBeGreaterThan(0);
    end(alice, bob);
    expect(ownObserversOf(alice)).toBe(0);
    return listenersOf(alice);
  };
  const idle = await listeners(({ room }) => room.destroy());
  for (const { run } of Object.values(DURING)) {
    const nested = (alice: Peer, bob: Peer) =>
      run(alice, bob, () => {
        type(alice, 'C', 1);
        alice.room.destroy();
      });
    expect(await listeners(nested)).toBe(idle);
    expect(await listeners((alice, bob) => run(alice, bob, () => alice.room.destroy()))).toBe(idle);
  }
});

test('a session ends completely when a listener of presence throws', async () => {
  const { alice } = await open();
  const statuses: string[] = [];
  alice.room.session.subscribeStatus((status) => statuses.push(status));
  const stop = () => {
    throw new Error('host listener');
  };
  alice.awareness.on('change', stop);
  type(alice, 'A', 0);
  expect(() => alice.room.session.destroy()).toThrow('host listener');
  alice.awareness.off('change', stop);
  expect(statuses).toEqual(['destroyed']);
  expect(alice.room.session.attached).toBe(false);
  expect(ownObserversOf(alice)).toBe(0);
  expect(saved(alice)).toBe('Aabc|def');
});

test('an edit made while an editor takes the document that it is attached to stays', async () => {
  const { alice, bob } = await open();
  alice.detach();
  type(bob, 'B', 0);
  sync(bob, alice);
  const stop = alice.store.subscribe(() => {
    stop();
    type(alice, 'C', 1);
  });
  alice.room.session.attach(alice.port);
  expect(everywhere(alice)).toEqual(['Babc|Cdef', 'Babc|Cdef']);
  sync(alice, bob);
  expect(everywhere(bob)).toEqual(['Babc|Cdef', 'Babc|Cdef']);
});

test('an edit that is refused after the session ended does not change its status', async () => {
  const { alice } = await open();
  attachThrough(alice, (journal, deliver) => {
    once(alice, () => {
      deliver(UNKNOWN);
      alice.room.destroy();
    });
    deliver(journal);
  });
  type(alice, 'A', 0);
  expect(alice.room.session.status()).toBe('destroyed');
  expect(saved(alice)).toBe('Aabc|def');
});

test('a picture that a listener inserts keeps its file when the editor detaches', async () => {
  const { alice, bob } = await open();
  let insert = (): void => {};
  attachThrough(alice, (journal, deliver) => {
    if (journal.effects.some(({ kind }) => kind === 'putBinary')) insert = () => deliver(journal);
    else deliver(journal);
  });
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
  once(alice, () => {
    insert();
    alice.detach();
  });
  type(alice, 'A', 0);
  expect(alice.room.session.status()).toBe('ready');
  sync(alice, bob);
  const { partBytes } = harness.packageOf(bob);
  expect([...partBytes].find(([name]) => name.includes('/media/'))?.[1]).toEqual(PNG_1X1);
});

test('undo of a group that a listener made takes back no older group', async () => {
  const { alice, bob } = await open();
  const { session } = alice.room;
  once(alice, () => {
    for (const [typed, index] of [
      ['C', 0],
      ['D', 1],
    ] as const) {
      const group = session.beginUndoGroup();
      type(alice, typed, index);
      group.end();
    }
  });
  type(alice, 'A', 0);
  sync(alice, bob);
  edit(bob, { op: 'deleteText', paragraphId: harness.paragraphIdAt(bob, 1), start: 0, end: 1 });
  sync(bob, alice);
  expect(shown(alice)).toBe('CAabc|def');
  // Another participant removed everything that the last group wrote.
  expect(session.undo()).toBe(true);
  expect(shown(alice)).toBe('CAabc|def');
  expect(session.undo()).toBe(true);
  expect(everywhere(alice)).toEqual(['Aabc|def', 'Aabc|def']);
});

describe('a listener that throws', () => {
  for (const event of [
    'beforeAllTransactions',
    'beforeTransaction',
    'afterTransactionCleanup',
    'update',
    'updateV2',
  ] as const) {
    test(`an interruption in ${event} stops both sessions of the room`, async () => {
      const { alice, bob } = await open();
      const agent = await harness.share(alice, 'agent');
      alice.ydoc.once(event, () => {
        throw new Error('host listener');
      });
      expect(() => type(alice, 'A', 0)).toThrow('host listener');
      expect(everywhere(alice)).toEqual(['Aabc|def', 'Aabc|def']);
      for (const peer of [alice, agent]) {
        expect(peer.room.session.gateOperations([], { kind: 'body' })).toBe(
          'collaboration-session-not-ready'
        );
        expect(peer.room.session.undo()).toBe(false);
      }
      // Recover the first edit from the complete state, then continue on a fresh document.
      sync(alice, bob);
      expect(everywhere(bob)).toEqual(['Aabc|def', 'Aabc|def']);
      type(bob, 'Z', 0);
      expect(everywhere(bob)).toEqual(['ZAabc|def', 'ZAabc|def']);
    });
  }

  test('each time reports each error, and gets each change once', async () => {
    const { alice } = await open();
    let changes = 0;
    const listener = () => {
      changes += 1;
      throw new Error(`host listener ${changes}`);
    };
    alice.ydoc.on('afterTransaction', listener);
    expect(() => type(alice, 'A', 0)).toThrow('host listener 1');
    expect(() => type(alice, 'Z', 0)).toThrow('host listener 2');
    alice.ydoc.off('afterTransaction', listener);
    type(alice, 'Y', 0);
    expect(changes).toBe(2);
    expect(everywhere(alice)).toEqual(['YZAabc|def', 'YZAabc|def']);
  });

  test('while the editor takes a change keeps the edits before the error', async () => {
    const { alice, bob } = await open();
    type(bob, 'B', 0);
    const stop = alice.store.subscribe(() => {
      stop();
      type(alice, 'C', 1);
      throw new Error('host listener');
    });
    sync(bob, alice);
    expect(everywhere(alice)).toEqual(['Babc|Cdef', 'Babc|Cdef']);
    expect(alice.room.session.status()).toBe('error');
    type(bob, 'E', 0);
    sync(bob, alice);
    expect(alice.room.session.status()).toBe('ready');
    expect(everywhere(alice)).toEqual(['EBabc|Cdef', 'EBabc|Cdef']);
  });

  test('during an undo keeps the edits before the error', async () => {
    const { alice, bob } = await open();
    const { session } = alice.room;
    type(alice, 'A', 0);
    const stop = alice.store.subscribe(() => {
      stop();
      type(alice, 'C', 1);
      throw new Error('host listener');
    });
    expect(session.undo()).toBe(true);
    expect(session.status()).toBe('error');
    session.setTransportStatus('ready');
    expect(session.status()).toBe('ready');
    expect(everywhere(alice)).toEqual(['abc|Cdef', 'abc|Cdef']);
    sync(alice, bob);
    expect(everywhere(bob)).toEqual(['abc|Cdef', 'abc|Cdef']);
  });

  test('for the status, during an undo, does not keep the undo from the room', async () => {
    const { alice, bob } = await open();
    const { session } = alice.room;
    type(alice, 'A', 0);
    sync(alice, bob);
    const stops = [
      alice.store.subscribe(() => {
        throw new Error('host listener');
      }),
      session.subscribeStatus(() => {
        throw new Error('status listener');
      }),
    ];
    expect(() => session.undo()).toThrow('status listener');
    for (const stop of stops) stop();
    session.setTransportStatus('ready');
    type(alice, 'C', 1);
    expect(everywhere(alice)).toEqual(['abc|Cdef', 'abc|Cdef']);
    sync(alice, bob);
    expect(everywhere(bob)).toEqual(['abc|Cdef', 'abc|Cdef']);
  });

  test('after an edit does not leave the edit for later', async () => {
    const { alice, bob } = await open();
    once(alice, () => {
      const paragraphId = harness.paragraphIdAt(alice, 1);
      edit(alice, { op: 'deleteText', paragraphId, start: 0, end: 1 });
      throw new Error('host listener');
    });
    expect(() => type(alice, 'A', 0)).toThrow('host listener');
    expect(everywhere(alice)).toEqual(['Aabc|ef', 'Aabc|ef']);
    // A delete that arrived after this would delete the wrong character.
    type(bob, 'B', 1);
    sync(bob, alice);
    expect(everywhere(alice)).toEqual(['Aabc|Bef', 'Aabc|Bef']);
  });
});

test('a refused edit goes, and the edits before it and after it stay', async () => {
  const { alice, bob } = await open();
  const { session } = alice.room;
  let journals = 0;
  attachThrough(alice, (journal, deliver) => {
    journals += 1;
    deliver(journals === 2 ? UNKNOWN : journal);
  });
  once(alice, () => {
    // The second journal: `G` comes before `D`.
    for (const typed of ['C', 'D', 'E']) type(alice, typed, 1);
  });
  let refused = false;
  session.subscribeStatus((status) => {
    if (status === 'error') refused = true;
    else if (refused) {
      refused = false;
      type(alice, 'G', 1);
    }
  });
  type(alice, 'A', 0);
  expect(everywhere(alice)).toEqual(['Aabc|EDGdef', 'Aabc|EDGdef']);
  sync(alice, bob);
  expect(everywhere(bob)).toEqual(['Aabc|EDGdef', 'Aabc|EDGdef']);
});

describe('an undo and a redo that take several changes', () => {
  /** `abc|def` with `X` for `ab`, and then as one paragraph. */
  async function joined() {
    const peers = await open();
    const { alice, bob } = peers;
    const id = (index: number) => harness.paragraphIdAt(alice, index);
    edit(alice, { op: 'deleteText', paragraphId: id(0), start: 0, end: 2 });
    edit(alice, { op: 'insertText', paragraphId: id(0), offset: 1, text: 'X' });
    edit(alice, { op: 'joinParagraphs', firstId: id(0), secondId: id(1) });
    sync(alice, bob);
    let changes = 0;
    alice.ydoc.on('afterTransaction', () => (changes += 1));
    const statuses: string[] = [];
    alice.room.session.subscribeStatus((status) => statuses.push(status));
    return { ...peers, statuses, sent: () => changes };
  }
  const STEPS = { undo: 'abc|def', redo: 'cXdef' } as const;

  for (const [step, whole] of Object.entries(STEPS) as [keyof typeof STEPS, string][]) {
    const before = step === 'undo' ? STEPS.redo : STEPS.undo;
    const run = async () => {
      const peers = await joined();
      if (step === 'redo') peers.alice.room.session.undo();
      expect(shown(peers.alice)).toBe(before);
      return peers;
    };

    test(`show the ${step} to a listener as one step`, async () => {
      const { alice, sent } = await run();
      const from = sent();
      const editor: string[] = [];
      const room: string[] = [];
      alice.store.subscribe(() => editor.push(`${shown(alice)} ${sent() - from}`));
      alice.ydoc.on('afterTransaction', () => room.push(shown(alice)));
      expect(alice.room.session[step]()).toBe(true);
      expect(editor).toEqual([`${whole} 0`]);
      expect(room).toEqual([whole]);
      expect(saved(alice)).toBe(whole);
    });

    test(`show the ${step} as a change of its author`, async () => {
      const { alice, bob } = await run();
      const actors: string[] = [];
      alice.detach();
      alice.room.session.attach({
        ...alice.port,
        applyRemotePackage: (content, mutation) => {
          actors.push(mutation.actorId);
          return alice.port.applyRemotePackage(content, mutation);
        },
      });
      actors.length = 0;
      expect(alice.room.session[step]()).toBe(true);
      type(bob, 'B', 0);
      sync(bob, alice);
      expect(actors).toEqual(['alice', 'remote']);
    });

    for (const event of [
      'beforeAllTransactions',
      'beforeTransaction',
      'afterTransaction',
      'update',
    ])
      test(`keep edits that a listener of ${event} makes in the ${step}`, async () => {
        const { alice, bob, statuses } = await run();
        alice.ydoc.once(event as 'update', () => {
          type(alice, 'C', 0);
          edit(alice, {
            op: 'splitParagraph',
            paragraphId: harness.paragraphIdAt(alice, 0),
            offset: 2,
          });
          type(alice, 'D', 1);
        });
        expect(alice.room.session[step]()).toBe(true);
        const text = `C${whole[0]}|D${whole.slice(1)}`;
        expect(everywhere(alice)).toEqual([text, text]);
        expect(statuses).toEqual([]);
        sync(alice, bob);
        expect(everywhere(bob)).toEqual([text, text]);
        // The listener typed after this step, so its edits come undone without it.
        expect(alice.room.session.undo()).toBe(true);
        expect(everywhere(alice)).toEqual([whole, whole]);
      });

    test(`put the whole ${step} in the room when a listener throws`, async () => {
      const { alice, bob } = await run();
      alice.ydoc.once('beforeTransaction', () => {
        type(alice, 'C', 0);
        throw new Error('host listener');
      });
      expect(() => alice.room.session[step]()).toThrow('host listener');
      expect(everywhere(alice)).toEqual([`C${whole}`, `C${whole}`]);
      expect(alice.room.session.gateOperations([], { kind: 'body' })).toBe(
        'collaboration-session-not-ready'
      );
      sync(alice, bob);
      expect(everywhere(bob)).toEqual([`C${whole}`, `C${whole}`]);
      type(bob, 'D', 0);
      expect(everywhere(bob)).toEqual([`DC${whole}`, `DC${whole}`]);
    });
  }
});

describe('a listener edits a paragraph that two people changed at the same time', () => {
  const id = (peer: Peer, index: number) => harness.paragraphIdAt(peer, index);
  const typing = (paragraphId: string, offset: number, text: string): TreeDocOp => ({
    op: 'insertText',
    paragraphId,
    offset,
    text,
  });
  const deletion = (paragraphId: string, start: number, end: number): TreeDocOp => ({
    op: 'deleteText',
    paragraphId,
    start,
    end,
  });
  const split = (paragraphId: string, offset: number): TreeDocOp => ({
    op: 'splitParagraph',
    paragraphId,
    offset,
  });

  /** Bob joins the paragraphs while Alice types in the second one. It then shows in parts. */
  async function joined(bytes?: Uint8Array, offset = 1, text = 'X') {
    const { alice, bob } = await open(bytes);
    edit(bob, { op: 'joinParagraphs', firstId: id(bob, 0), secondId: id(bob, 1) });
    edit(alice, typing(id(alice, 1), offset, text));
    sync(bob, alice);
    return { alice, bob };
  }
  /** Bob splits the second paragraph while Alice types X in the end that moves. */
  async function parted() {
    const { alice, bob } = await open();
    edit(bob, split(id(bob, 1), 1));
    edit(alice, typing(id(alice, 1), 2, 'X'));
    sync(bob, alice);
    expect(shown(alice)).toBe('abc|d|eXf');
    return { alice, bob };
  }

  type Edits = (paragraphId: string) => readonly TreeDocOp[];
  /** Each after an edit that types A before `ef`. */
  const EDITS: Record<string, readonly [edits: Edits, text: string]> = {
    'splits it': [(p) => [split(p, 7)], 'abcdXAe|f'],
    'splits off its start': [(p) => [split(p, 1)], 'a|bcdXAef'],
    'types in it twice': [(p) => [typing(p, 7, 'C'), typing(p, 7, 'D')], 'abcdXAeDCf'],
    'deletes a part and types in the last one': [
      (p) => [deletion(p, 4, 6), typing(p, 5, 'C'), deletion(p, 4, 5)],
      'abcdCf',
    ],
    'formats a part and splits the last one': [
      (p) => [
        {
          op: 'setRunProperties',
          paragraphId: p,
          start: 4,
          end: 5,
          properties: [{ localName: 'b' }],
        },
        split(p, 7),
      ],
      'abcdXAe|f',
    ],
  };

  async function expectShared(alice: Peer, bob: Peer, text: string) {
    expect(alice.room.session.status()).not.toBe('error');
    expect(everywhere(alice)).toEqual([text, text]);
    sync(alice, bob);
    expect(everywhere(bob)).toEqual([text, text]);
  }

  for (const [name, [edits, text]] of Object.entries(EDITS)) {
    test(`and ${name}`, async () => {
      const { alice, bob } = await joined();
      expect(shown(alice)).toBe('abcdXef');
      once(alice, () => {
        for (const op of edits(id(alice, 0))) edit(alice, op);
      });
      edit(alice, typing(id(alice, 0), 5, 'A'));
      await expectShared(alice, bob, text);
    });
  }

  test('and types in each part, after a deletion that puts the parts together', async () => {
    const { alice, bob } = await parted();
    once(alice, () => {
      edit(alice, typing(id(alice, 2), 1, 'C'));
      edit(alice, typing(id(alice, 2), 3, 'D'));
    });
    edit(alice, deletion(id(alice, 2), 1, 2));
    await expectShared(alice, bob, 'abc|d|eCfD');
  });

  test('and deletes in the text that the edit split off', async () => {
    const { alice, bob } = await open(docx('abc', 'def', 'ghi'));
    edit(bob, deletion(id(bob, 1), 0, 1));
    edit(alice, { op: 'joinParagraphs', firstId: id(alice, 0), secondId: id(alice, 1) });
    sync(bob, alice);
    once(alice, () => edit(alice, deletion(id(alice, 1), 0, 1)));
    edit(alice, split(id(alice, 0), 3));
    await expectShared(alice, bob, 'abc|f|ghi');
  });

  test('and pastes letters that it already has', async () => {
    const { alice, bob } = await joined(docx('ab', 'aabaab'), 1, 'b');
    sync(alice, bob);
    expect(shown(bob)).toBe('abababaab');
    edit(bob, typing(id(bob, 0), 6, 'Q'));
    once(alice, () => edit(alice, split(id(alice, 0), 4), typing(id(alice, 0), 4, 'ba')));
    edit(alice, deletion(id(alice, 0), 7, 8));
    expect(everywhere(alice)).toEqual(['ababba|abab', 'ababba|abab']);
    // The paste moved the letters after it, and not the ones that it brought.
    sync(bob, alice);
    await expectShared(alice, bob, 'ababba|abQab');
  });

  test('and an edit after a refused one goes to the right place', async () => {
    const { alice, bob } = await joined();
    let journals = 0;
    attachThrough(alice, (journal, deliver) => {
      journals += 1;
      deliver(journals === 2 ? UNKNOWN : journal);
    });
    once(alice, () => type(alice, 'C', 0));
    edit(alice, deletion(id(alice, 0), 4, 5));
    expect(everywhere(alice)).toEqual(['abcdef', 'abcdef']);
    edit(alice, typing(id(alice, 0), 5, 'D'));
    await expectShared(alice, bob, 'abcdeDf');
  });
});

test('an edit of text that shared state shows elsewhere writes no letter twice', async () => {
  const { alice, bob } = await open();
  const id = (index: number) => harness.paragraphIdAt(alice, index);
  edit(alice, { op: 'joinParagraphs', firstId: id(0), secondId: id(1) });
  edit(alice, { op: 'splitParagraph', paragraphId: id(0), offset: 5 });
  once(alice, () => {
    // The letter that X follows goes, and shared state can show X at the end of the text before.
    edit(alice, { op: 'deleteText', paragraphId: id(1), start: 0, end: 1 });
    edit(alice, { op: 'insertText', paragraphId: id(1), offset: 0, text: 'Y' });
  });
  edit(alice, { op: 'insertText', paragraphId: id(1), offset: 1, text: 'X' });
  sync(alice, bob);
  const text = shown(alice);
  expect(text.split('X')).toHaveLength(2);
  expect([...everywhere(alice), ...everywhere(bob)]).toEqual([text, text, text, text]);
});

test('typing after a listener edited takes the short way again', async () => {
  const { alice } = await open();
  const paragraphId = harness.paragraphIdAt(alice, 0);
  once(alice, () => type(alice, 'C', 1));
  edit(alice, { op: 'deleteText', paragraphId, start: 0, end: 1 });
  const before = typedInsertsWritten();
  type(alice, 'D', 0);
  expect(typedInsertsWritten()).toBe(before + 1);
  expect(everywhere(alice)).toEqual(['Dbc|Cdef', 'Dbc|Cdef']);
});
