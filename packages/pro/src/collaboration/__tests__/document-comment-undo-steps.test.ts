/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Which undo steps count as a comment step, and how they sit beside other history.
//
// An undo changes nothing only for a step that holds one new comment (`w:comment`, ECMA-376
// Part 1, 17.13.4.2) and nothing else. A history group with other edits undoes as a whole. The
// rule holds after a redo, and an emptied step above a comment step does not pass on into it.

import { describe, expect, test } from 'bun:test';
import { applyPackageUpdate } from '../../../../core/src/store/store/tree-package-update.ts';
import {
  addPackageComment,
  deletePackageComments,
  normalizeParagraphIdentity,
  readOoxmlPackage,
  setPackageCommentResolved,
  TreePackageStore,
  writeOoxmlPackage,
} from '@docx-editor.dev/core/store';
import { isNewCommentJournal } from '@docx-editor.dev/core/collaboration/replication';
import { packageFingerprint } from './document-support.ts';
import {
  BODY,
  comment,
  commentIds,
  expectConverged,
  expectEditable,
  expectNoOrphans,
  expectSavedAndJoined,
  flush,
  join,
  markerIds,
  packageOf,
  paragraphId,
  paragraphIdIn,
  remove,
  room,
  sorted,
  stopCapturing,
  type,
  type Peer,
} from './document-comment-undo-support.ts';

describe('an undo of a comment step that the drop rule must read correctly', () => {
  test('after an undo and a redo of the comment, a reply still keeps it', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    const reply = comment(bob, 1, 'reply', parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, reply]));
      expectNoOrphans(peer);
    }
    expect(alice.room.session.canRedo()).toBe(false);
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test('a comment in the middle of a paragraph is a step with nothing but the comment', async () => {
    const peers = await room();
    const [alice, bob] = peers as [Peer, Peer, Peer];
    const result = addPackageComment(
      alice.store,
      {
        anchor: { paragraphId: paragraphId(alice, 0), start: 1, end: 3 },
        author: 'alice',
        text: 'remark',
        actorId: 'alice',
      },
      BODY
    );
    if (!result.ok) throw new Error(String(result.reason));
    alice.port.flushPendingJournals();
    const reply = comment(bob, 1, 'reply', result.commentId);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([result.commentId, reply]));
      expectNoOrphans(peer);
    }
    expectConverged(peers);
  });

  test('an undo group with a comment and typing undoes as a whole, and the reply stays a comment', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const other = comment(carol, 2, 'other remark');
    flush(peers);
    const before = packageFingerprint(packageOf(alice));
    const group = alice.room.session.beginUndoGroup();
    type(alice, 2, 'ZZZ');
    const parent = comment(alice, 0, 'remark');
    type(alice, 2, 'YYY');
    group.end();
    flush(peers);
    const reply = comment(bob, 1, 'reply', parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    // The typing and the comment go. The reply stays, as a comment of its own.
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, reply]));
      expect(sorted(markerIds(packageOf(peer)))).toEqual(sorted([other, reply]));
    }
    expectConverged(peers);
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, parent, reply]));
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    expect(packageFingerprint(packageOf(alice))).not.toBe(before);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test('a group that adds a comment and deletes it again undoes its typing', async () => {
    const peers = await room();
    const [alice] = peers as [Peer, Peer, Peer];
    const before = packageFingerprint(packageOf(alice));
    const group = alice.room.session.beginUndoGroup();
    type(alice, 2, 'ZZZ');
    const own = comment(alice, 0, 'remark');
    expect(deletePackageComments(alice.store, [{ commentId: own }])).toBe(true);
    alice.port.flushPendingJournals();
    group.end();
    flush(peers);
    const typed = packageFingerprint(packageOf(alice));
    expect(typed).not.toBe(before);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) expect(commentIds(packageOf(peer))).toEqual([]);
    expect(packageFingerprint(packageOf(alice))).not.toBe(typed);
    expect(alice.room.session.canRedo()).toBe(true);
    expectConverged(peers);
  });

  test("an undo of a comment that another participant deleted changes nothing, and that participant's undo restores it whole", async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const other = comment(carol, 2, 'other remark');
    const parent = comment(alice, 0, 'remark');
    flush(peers);
    const whole = packageFingerprint(packageOf(alice));
    remove(bob, parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, parent]));
      expectNoOrphans(peer);
      expect(packageFingerprint(packageOf(peer))).toBe(whole);
    }
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });
});

describe('an undo of a comment step beside other history', () => {
  test('a group with a comment and a block delete undoes as a whole', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const other = comment(carol, 2, 'other remark');
    flush(peers);
    const before = packageFingerprint(packageOf(alice));
    const group = alice.room.session.beginUndoGroup();
    const removed = alice.store.transact(BODY, (context) => {
      context.apply({ op: 'deleteBlock', blockId: paragraphId(alice, 1) });
    });
    if (!removed.ok) throw new Error(removed.detail ?? removed.reason);
    alice.port.flushPendingJournals();
    const parent = comment(alice, 0, 'remark');
    group.end();
    flush(peers);
    const reply = comment(bob, 0, 'reply', parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    // The paragraph is back and the comment is gone. The reply stays, as a comment of its own.
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, reply]));
    }
    expect(alice.room.session.canRedo()).toBe(true);
    expectConverged(peers);
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, parent, reply]));
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    expect(packageFingerprint(packageOf(alice))).not.toBe(before);
  });

  test('only the journal of a new comment reads as one', async () => {
    const peers = await room();
    const [alice] = peers as [Peer, Peer, Peer];
    const seen: boolean[] = [];
    const stop = alice.port.observePrimitiveJournal((journal) => {
      seen.push(isNewCommentJournal(journal));
    });
    const parent = comment(alice, 0, 'remark');
    comment(alice, 1, 'reply', parent);
    // The first comment of a session creates the comment parts in a journal of their own,
    // outside shared undo (`comment-part-setup.ts`). That journal is not a comment's.
    expect(seen).toEqual([false, true, true]);
    seen.length = 0;
    type(alice, 2, 'x');
    expect(setPackageCommentResolved(alice.store, parent, true).ok).toBe(true);
    alice.port.flushPendingJournals();
    remove(alice, parent);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    expect(seen).not.toContain(true);
    stop();
  });

  test('a deleted thread from before a reload does not block the undo of a new comment', async () => {
    const peers = await room();
    const [alice, bob] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    comment(bob, 1, 'reply', parent);
    flush(peers);
    remove(alice, parent);
    flush(peers);
    // Alice opens the room again. Her new store did not see the deleted comment, so her next
    // comment takes its id, and with the id its paraId, which the deleted reply's entry names.
    const again = await join(alice, 'alice');
    const everyone = [...peers, again];
    const fresh = comment(again, 0, 'new remark');
    flush(everyone);
    expect(fresh).toBe(parent);
    expect(again.room.session.undo()).toBe(true);
    flush(everyone);
    for (const peer of everyone) {
      expect(commentIds(packageOf(peer))).toEqual([]);
      expectNoOrphans(peer);
    }
    expect(again.room.session.canRedo()).toBe(true);
    expectConverged(everyone);
  });

  test('a document update that types and adds a comment undoes as a whole', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const other = comment(carol, 2, 'other remark');
    flush(peers);
    const before = packageFingerprint(packageOf(alice));
    // The update comes from a copy of the document that got text and a comment.
    const copy = readOoxmlPackage(writeOoxmlPackage(packageOf(alice)));
    if (!copy.ok) throw new Error(copy.reason);
    const main = copy.package.parts.get(copy.package.mainDocumentPart)!;
    const scratch = new TreePackageStore(copy.package, normalizeParagraphIdentity(main));
    const typed = scratch.transact(BODY, (context) => {
      context.apply({
        op: 'insertText',
        paragraphId: paragraphIdIn(scratch, 0),
        offset: 0,
        text: 'UPDATED ',
      });
    });
    if (!typed.ok) throw new Error(typed.detail ?? typed.reason);
    const added = addPackageComment(
      scratch,
      {
        anchor: { paragraphId: paragraphIdIn(scratch, 1), start: 0, end: 3 },
        author: 'alice',
        text: 'from the update',
        actorId: 'alice',
      },
      BODY
    );
    if (!added.ok) throw new Error(String(added.reason));
    stopCapturing(alice);
    const update = applyPackageUpdate(alice.store, scratch.currentPackage());
    if (!update.ok) throw new Error(update.reason);
    alice.port.flushPendingJournals();
    stopCapturing(alice);
    flush(peers);
    const updated = packageFingerprint(packageOf(alice));
    expect(updated).not.toBe(before);
    const fromUpdate = commentIds(packageOf(alice)).filter((id) => id !== other);
    expect(fromUpdate).toHaveLength(1);
    const reply = comment(bob, 0, 'reply', fromUpdate[0]!);
    flush(peers);
    // The update is one step with text and a comment, so its undo reverts all of it.
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, reply]));
    }
    expect(alice.room.session.canRedo()).toBe(true);
    expectConverged(peers);
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, ...fromUpdate, reply]));
      expectNoOrphans(peer);
    }
    expectConverged(peers);
  });

  test('after an undo and a redo of the comment, a delete by another participant still keeps it whole', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const other = comment(carol, 2, 'other remark');
    const parent = comment(alice, 0, 'remark');
    flush(peers);
    const whole = packageFingerprint(packageOf(alice));
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    expect(packageFingerprint(packageOf(alice))).toBe(whole);
    remove(bob, parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    expect(alice.room.session.canRedo()).toBe(false);
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, parent]));
      expect(packageFingerprint(packageOf(peer))).toBe(whole);
      expectNoOrphans(peer);
    }
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  for (const first of [true, false]) {
    const which = first ? 'the first comment' : 'a later comment';
    test(`a group that adds and deletes ${which} leaves no comment after undo, redo, and undo`, async () => {
      const peers = await room();
      const [alice, , carol] = peers as [Peer, Peer, Peer];
      const others = first ? [] : [comment(carol, 2, 'other remark')];
      flush(peers);
      const group = alice.room.session.beginUndoGroup();
      type(alice, 2, 'ZZZ');
      const own = comment(alice, 0, 'remark');
      expect(deletePackageComments(alice.store, [{ commentId: own }])).toBe(true);
      alice.port.flushPendingJournals();
      group.end();
      flush(peers);
      for (const step of ['undo', 'redo', 'undo'] as const) {
        expect(alice.room.session[step]()).toBe(true);
        flush(peers);
        for (const peer of peers) {
          expect(commentIds(packageOf(peer))).toEqual(others);
          expectNoOrphans(peer);
        }
        expectConverged(peers);
      }
      const dave = await expectSavedAndJoined(peers);
      expect(commentIds(packageOf(dave))).toEqual(others);
    });
  }

  test('an undo of an emptied step above a comment step does not pass on into the comment step', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    const reply = comment(bob, 1, 'reply', parent);
    flush(peers);
    stopCapturing(alice);
    expect(setPackageCommentResolved(alice.store, parent, true).ok).toBe(true);
    alice.port.flushPendingJournals();
    stopCapturing(alice);
    flush(peers);
    expect(setPackageCommentResolved(bob.store, parent, false).ok).toBe(true);
    flush(peers);
    // Bob's reopen replaced what Alice's resolve wrote. Her undo of it has nothing to reverse.
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, reply]));
      expectNoOrphans(peer);
    }
    // The next undo is the comment's own, and the reply keeps the comment.
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, reply]));
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });
});
