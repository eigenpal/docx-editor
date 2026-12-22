import { expect, test } from 'bun:test';
import * as Y from 'yjs';
import {
  createPeerHarness,
  zipDocument,
  type Peer,
} from '@docx-editor.dev/pro/collaboration/__tests__/document-peer-support.ts';
import { apply, compareReaders, documentBody, mount } from './editor.ts';

// PB-04. Two w:t elements (CT_Text, ECMA-376 Part 1 §17.3.3.31) in separate
// w:r elements (CT_R, §17.3.2.25) contribute the same letter. Removing the
// break between w:p elements (CT_P, §17.3.1.22) must keep both identities.
// Seeing XXR cannot distinguish a swap or two copies of the same input.
const orders = [
  [1, 2, 3],
  [1, 3, 2],
  [2, 1, 3],
  [2, 3, 1],
  [3, 1, 2],
  [3, 2, 1],
] as const;

function send(from: Peer, to: Peer) {
  from.room.session.flushPendingJournals();
  Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc), 'relay');
}

async function check([a, b, c]: (typeof orders)[number], first: 'alice' | 'bob', erase: 1 | 2) {
  const harness = createPeerHarness(
    'equal-text',
    { offlineEditing: true },
    { alice: a, bob: b, carol: c }
  );
  const live: ReturnType<typeof mount>[] = [];
  try {
    const pair = await harness.pair(zipDocument(documentBody(['L', 'R'])));
    const carol = await harness.joinDetached(pair.alice, 'carol');
    const alice = mount(pair.alice, 'Alice');
    live.push(alice);
    const bob = mount(pair.bob, 'Bob');
    live.push(bob);
    const witness = mount(carol, 'Carol');
    live.push(witness);
    async function read(checkpoint: string, expected: string[], readers = live) {
      const peer = await harness.joinDetached(carol, 'fresh');
      const fresh = mount(peer, 'Fresh');
      try {
        const { paragraphs } = await compareReaders(checkpoint, readers, fresh);
        expect(paragraphs, checkpoint).toEqual(expected);
      } finally {
        fresh.close();
        harness.leave(peer);
      }
    }

    pair.pause();
    apply(alice.editor, ['type', 0, 1, 'X']);
    apply(bob.editor, ['type', 1, 0, 'X']);
    send(pair[first], carol);
    await read('first delivery', first === 'alice' ? ['LX', 'R'] : ['L', 'XR'], [witness]);
    send(pair[first === 'alice' ? 'bob' : 'alice'], carol);
    await read('both insertions', ['LX', 'XR'], [witness]);
    apply(witness.editor, ['erase', 0, 1]);
    carol.room.session.flushPendingJournals();
    apply(witness.editor, ['join', 1]);
    send(carol, pair.alice);
    send(carol, pair.bob);
    // The queued updates repeat the two original insertions.
    pair.resume();
    await read('joined', ['XXR']);

    apply(witness.editor, ['erase', 0, erase]);
    send(carol, pair.alice);
    send(carol, pair.bob);
    await read('one X removed', ['XR']);
    const withdrawn = erase === 1 ? alice : bob;
    const remaining = erase === 1 ? bob : alice;
    // Withdrawing the removed X must leave the other author's X intact.
    for (const author of [withdrawn, remaining]) {
      const label = author.author + ' undoes the insertion';
      expect(author.editor.exec({ type: 'undo' }).ok, label).toBe(true);
      send(author === alice ? pair.alice : pair.bob, carol);
      await read(label, [author === withdrawn ? 'XR' : 'R']);
    }
  } finally {
    for (const reader of live) reader.close();
    harness.cleanup();
  }
}

for (const ids of orders) {
  for (const first of ['alice', 'bob'] as const) {
    for (const erase of [1, 2] as const) {
      test(
        `PB-04 Alice/Bob/Carol ${ids.join('/')}, ${first} first, delete X ${erase}`,
        () => check(ids, first, erase),
        60_000
      );
    }
  }
}
