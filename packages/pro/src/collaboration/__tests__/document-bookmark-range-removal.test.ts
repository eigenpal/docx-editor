/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A range deletion removes each enclosed bookmark with one deleteBookmark pair op. A local
// edit can remove such a run with one rebuild, but a shared session records each marker: the
// pair is a w:bookmarkStart (CT_Bookmark, ECMA-376 Part 1 §17.13.6.2) and a w:bookmarkEnd
// (CT_MarkupRange, §17.13.6.1), and the peer replays each removal.

import { afterEach, describe, expect, spyOn, test } from 'bun:test';
import { listBookmarks, type TreeDocOp } from '@docx-editor.dev/core/store';
import { listBookmarkPairs } from '../../../../core/src/store/package/bookmark-list.ts';
import { enclosedBookmarkDeletions } from '../../../../core/src/store/store/tree-op-bookmarks.ts';
import * as many from '../../../../core/src/store/package/ooxml-remove-many.ts';
import { tryPreparedBodyOps } from '../../../../core/src/store/store/prepared-body-ops.ts';
import {
  BODY as BODY_SCOPE,
  createPeerHarness,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const peers = createPeerHarness('bookmark-range-removal-room');

const COUNT = 34;

function body(idOf: (index: number) => string = String): string {
  let xml = '';
  for (let index = 0; index < COUNT; index += 1) {
    const text = `<w:r><w:t>p${index}</w:t></w:r>`;
    xml +=
      index === 0 || index === COUNT - 1
        ? `<w:p>${text}</w:p>`
        : `<w:p><w:bookmarkStart w:id="${idOf(index)}" w:name="b${index}"/>${text}` +
          `<w:bookmarkEnd w:id="${idOf(index)}"/></w:p>`;
  }
  return `${xml}<w:sectPr/>`;
}

const spies: { mockRestore(): void }[] = [];
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  peers.cleanup();
});

function part(peer: Peer) {
  return peer.store.bodyStore().part;
}

/** The enclosed pair ops of a range from the first to the last paragraph. */
function enclosed(peer: Peer): readonly TreeDocOp[] {
  const order = Array.from({ length: COUNT }, (_, index) => peers.paragraphIdAt(peer, index));
  return enclosedBookmarkDeletions(
    part(peer),
    { paragraphId: order[0]!, offset: 1 },
    { paragraphId: order[COUNT - 1]!, offset: 1 },
    order
  );
}

/** The editor's lane: the store may take the leading run of pair ops as one batch. */
function removeAs(peer: Peer, ops: readonly TreeDocOp[], actor: boolean): void {
  const refusal = peer.room.session.gateOperations(ops, BODY_SCOPE);
  if (refusal) throw new Error(`gate refused: ${refusal}`);
  const result = peer.store.transact(
    BODY_SCOPE,
    (context) => {
      if (!tryPreparedBodyOps(context, ops)) for (const op of ops) context.apply(op);
    },
    actor ? { actorId: peer.room.session.identity.actorId } : {}
  );
  if (!result.ok) throw new Error(result.detail ?? result.reason);
  peer.port.flushPendingJournals();
}

function expectScanned(peer: Peer): void {
  const current = part(peer);
  const fresh = { ...current, root: { ...current.root } };
  expect(listBookmarkPairs(current)).toEqual(listBookmarkPairs(fresh));
  expect(listBookmarks(current)).toEqual(listBookmarks(fresh));
}

describe('enclosed bookmark removal in a shared session', () => {
  for (const actor of [false, true]) {
    test(`a concurrent removal and typing converge, with undo and redo (actor: ${actor})`, async () => {
      const { alice, bob, pause, resume } = await peers.pair(zipDocument(body()));
      const together = spyOn(many, 'removeNodesTogether');
      spies.push(together);
      const ops = enclosed(alice);
      expect(ops).toHaveLength(COUNT - 2);
      pause();
      removeAs(alice, ops, actor);
      // Bob removes one of the same pairs and types inside another bookmark.
      peers.apply(bob, [{ op: 'deleteBookmark', name: 'b5' }]);
      peers.apply(bob, [
        { op: 'insertText', paragraphId: peers.paragraphIdAt(bob, 9), offset: 1, text: 'Z' },
      ]);
      resume();
      peers.expectConverged(alice, bob);
      // A shared session records each marker, so no batch rebuild ran.
      for (const result of together.mock.results) expect(result.value).toBeNull();
      expect(listBookmarkPairs(part(alice))).toEqual([]);
      expect(listBookmarkPairs(part(bob))).toEqual([]);
      expectScanned(alice);
      expectScanned(bob);

      expect(alice.room.session.undo()).toBe(true);
      peers.expectConverged(alice, bob);
      expect(listBookmarkPairs(part(bob)).map((record) => record.name)).not.toContain('b5');
      expect(listBookmarkPairs(part(bob))).toHaveLength(COUNT - 3);
      expectScanned(bob);
      expect(alice.room.session.redo()).toBe(true);
      peers.expectConverged(alice, bob);
      expect(listBookmarkPairs(part(bob))).toEqual([]);

      const late = await peers.join(alice, 'late');
      peers.expectConverged(alice, late);
      expect(listBookmarkPairs(part(late))).toEqual([]);
    });
  }

  // Disjoint pairs that share one w:id leave together in a local edit. A shared session still
  // records each marker, and the peers converge.
  test('disjoint pairs with one w:id and concurrent typing converge, with undo and redo', async () => {
    const { alice, bob, pause, resume } = await peers.pair(zipDocument(body(() => '7')));
    const together = spyOn(many, 'removeNodesTogether');
    spies.push(together);
    const ops = enclosed(alice);
    expect(ops).toHaveLength(COUNT - 2);
    pause();
    removeAs(alice, ops, true);
    peers.apply(bob, [
      { op: 'insertText', paragraphId: peers.paragraphIdAt(bob, 9), offset: 1, text: 'Z' },
    ]);
    resume();
    peers.expectConverged(alice, bob);
    for (const result of together.mock.results) expect(result.value).toBeNull();
    expect(listBookmarkPairs(part(alice))).toEqual([]);
    expect(listBookmarkPairs(part(bob))).toEqual([]);
    expectScanned(alice);
    expectScanned(bob);

    expect(alice.room.session.undo()).toBe(true);
    peers.expectConverged(alice, bob);
    expect(listBookmarkPairs(part(bob))).toHaveLength(COUNT - 2);
    expectScanned(bob);
    expect(alice.room.session.redo()).toBe(true);
    peers.expectConverged(alice, bob);
    expect(listBookmarkPairs(part(bob))).toEqual([]);

    const late = await peers.join(alice, 'late');
    peers.expectConverged(alice, late);
    expect(listBookmarkPairs(part(late))).toEqual([]);
  });
});
