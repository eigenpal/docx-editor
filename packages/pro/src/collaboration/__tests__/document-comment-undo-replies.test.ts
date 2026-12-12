/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An undo of a comment step keeps what other participants built on it.
//
// A participant adds a comment (`w:comment`, ECMA-376 Part 1, 17.13.4.2) and another replies to
// it. The reply's thread entry (`w15:commentEx`, an extension with no ECMA-376 subclause) names
// the comment as its parent. An undo of the comment's creation then changes nothing, so no
// reply, marker (17.13.4.3, 17.13.4.4, 17.13.4.5), or thread entry is left with no parent, and no
// reply is lost. An undo of the step that created a comment part (`w:comments`, 17.13.4.6)
// keeps the part while it holds members of other participants. A reply whose parent is away,
// after a concurrent undo or a redo, shows as a comment and joins its thread when the parent
// comes back.

import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import {
  addPackageComment,
  readOoxmlPackage,
  setPackageCommentResolved,
  writeOoxmlPackage,
} from '@docx-editor.dev/core/store';
import { packageFingerprint } from './document-support.ts';
import {
  BODY,
  COMMENTS_PART,
  DANGLING_REPLY,
  SEEDED_PARENT_ENTRY,
  comment,
  commentIds,
  expectConverged,
  expectEditable,
  expectNoOrphans,
  expectSavedAndJoined,
  flush,
  hold,
  markerIds,
  packageOf,
  paragraphId,
  release,
  remove,
  room,
  sorted,
  threadEntries,
  type Peer,
} from './document-comment-undo-support.ts';

describe('an undo of a comment that other participants replied to', () => {
  for (const earlier of [false, true]) {
    const where = earlier ? 'into existing comment parts' : 'that created the comment parts';
    test(`undo of a replied comment ${where} changes nothing`, async () => {
      const peers = await room();
      const [alice, bob, carol] = peers as [Peer, Peer, Peer];
      if (earlier) {
        const first = comment(bob, 2, 'earlier remark');
        comment(carol, 2, 'earlier reply', first);
      }
      const parent = comment(alice, 0, 'remark');
      comment(carol, 1, 'first reply', parent);
      comment(carol, 1, 'second reply', parent);
      flush(peers);
      const all = commentIds(packageOf(alice));
      const entries = threadEntries(packageOf(alice));
      expect(all).toHaveLength((earlier ? 2 : 0) + 3);
      expect(alice.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(commentIds(packageOf(peer))).toEqual(all);
        expect(threadEntries(packageOf(peer))).toEqual(entries);
        expectNoOrphans(peer);
      }
      expectConverged(peers);
      // The step left the stack: it is not undone later, and nothing waits for a redo.
      expect(alice.room.session.canUndo()).toBe(false);
      expect(alice.room.session.canRedo()).toBe(false);
      // The author can still delete the thread, and an undo of that delete restores all of it.
      remove(alice, parent);
      flush(peers);
      for (const peer of peers) {
        expect(commentIds(packageOf(peer))).toHaveLength(earlier ? 2 : 0);
        expectNoOrphans(peer);
      }
      expect(alice.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted(all));
        expectNoOrphans(peer);
      }
      expectConverged(peers);
      const dave = await expectSavedAndJoined(peers);
      expectEditable([alice, carol, dave]);
    });
  }

  test('an undo of a reply with a reply below it changes nothing', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    const reply = comment(bob, 1, 'reply', parent);
    const nested = comment(carol, 2, 'nested reply', reply);
    flush(peers);
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, reply, nested]));
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test('when the replies are gone again, the undo removes the comment and each redo restores', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    const reply = comment(bob, 1, 'reply', parent);
    flush(peers);
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(packageOf(peer))).toEqual([]);
      expect(threadEntries(packageOf(peer))).toEqual([]);
      expectNoOrphans(peer);
    }
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    expect(bob.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, reply]));
      expect(threadEntries(packageOf(peer)).filter((entry) => entry.parent)).toHaveLength(1);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test('a reply that another participant deleted keeps the comment, and an undo of the delete restores the thread', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    const reply = comment(bob, 1, 'reply', parent);
    flush(peers);
    remove(carol, reply);
    flush(peers);
    for (const peer of peers) expect(commentIds(packageOf(peer))).toEqual([parent]);
    // Carol can undo her delete, so the reply still counts.
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) expect(commentIds(packageOf(peer))).toEqual([parent]);
    expect(carol.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, reply]));
      expect(threadEntries(packageOf(peer)).filter((entry) => entry.parent)).toHaveLength(1);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test("the author's own replies undo in order, and then the comment", async () => {
    const peers = await room();
    const [alice, , carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    comment(alice, 1, 'own reply', parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) expect(commentIds(packageOf(peer))).toEqual([parent]);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(packageOf(peer))).toEqual([]);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test('typing before a comment keeps its own undo step when the comment step is dropped', async () => {
    const peers = await room();
    const [alice, bob] = peers as [Peer, Peer, Peer];
    const before = packageFingerprint(packageOf(alice));
    const paragraph = paragraphId(alice, 2);
    const typed = alice.store.transact(BODY, (context) => {
      context.apply({ op: 'insertText', paragraphId: paragraph, offset: 0, text: 'x' });
    });
    expect(typed.ok).toBe(true);
    alice.port.flushPendingJournals();
    // No stop between the typing and the comment: the comment still starts a step of its own.
    const result = addPackageComment(
      alice.store,
      {
        anchor: { paragraphId: paragraphId(alice, 0), start: 0, end: 5 },
        author: 'alice',
        text: 'remark',
        actorId: 'alice',
      },
      BODY
    );
    if (!result.ok) throw new Error(String(result.reason));
    alice.port.flushPendingJournals();
    comment(bob, 1, 'reply', result.commentId);
    flush(peers);
    const withComment = packageFingerprint(packageOf(alice));
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    expect(packageFingerprint(packageOf(alice))).toBe(withComment);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    expect(packageFingerprint(packageOf(alice))).not.toBe(withComment);
    expect(packageFingerprint(packageOf(alice))).not.toBe(before);
    for (const peer of peers) {
      expect(commentIds(packageOf(peer))).toHaveLength(2);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
  });
});

describe('an undo of the step that created a comment part', () => {
  test("keeps the part for another participant's comment, and a redo restores both", async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    // Alice's comment creates the comments part. Carol comments on her own and resolves it.
    const first = comment(alice, 0, 'remark');
    const own = comment(carol, 1, 'own remark');
    expect(setPackageCommentResolved(carol.store, own, true).ok).toBe(true);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(packageOf(peer))).toEqual([own]);
      expect(threadEntries(packageOf(peer))).toHaveLength(1);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const erin = await expectSavedAndJoined(peers);
    expect(commentIds(packageOf(erin))).toEqual([own]);
    const everyone = [...peers, erin];
    expect(alice.room.session.redo()).toBe(true);
    flush(everyone);
    for (const peer of everyone) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([first, own]));
      // The redo restores the thread entry that each new comment writes.
      expect(threadEntries(packageOf(peer))).toHaveLength(2);
      expectNoOrphans(peer);
    }
    expectConverged(everyone);
    const dave = await expectSavedAndJoined(everyone);
    expectEditable([alice, bob, dave]);
  });

  test('keeps the thread part for the entries of another reply', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    // Bob's reply creates the part for thread entries. Carol's reply adds an entry to it.
    const first = comment(bob, 1, 'first reply', parent);
    const second = comment(carol, 2, 'second reply', parent);
    flush(peers);
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, second]));
      expect(threadEntries(packageOf(peer)).filter((entry) => entry.parent)).toHaveLength(1);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    expect(setPackageCommentResolved(alice.store, parent, true).ok).toBe(true);
    flush(peers);
    expect(bob.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([parent, first, second]));
      expect(threadEntries(packageOf(peer)).filter((entry) => entry.parent)).toHaveLength(2);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  test('keeps an empty comment part in the room, and a saved file holds no comment part', async () => {
    const peers = await room();
    const [alice, , carol] = peers as [Peer, Peer, Peer];
    comment(alice, 0, 'remark');
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(commentIds(packageOf(peer))).toEqual([]);
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const saved = readOoxmlPackage(writeOoxmlPackage(packageOf(alice)));
    if (!saved.ok) throw new Error(saved.reason);
    expect(saved.package.parts.has(COMMENTS_PART)).toBe(false);
    // The file names the comment part in no relationship and in no content type.
    const files = unzipSync(writeOoxmlPackage(packageOf(alice)));
    for (const name of ['word/_rels/document.xml.rels', '[Content_Types].xml']) {
      expect(strFromU8(files[name] ?? new Uint8Array())).not.toContain('comments');
    }
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) expect(commentIds(packageOf(peer))).toHaveLength(1);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });
});

describe('a reply whose parent is not in the document', () => {
  for (const first of [true, false]) {
    const which = first ? 'the first comment of the document' : 'a comment';
    test(`a reply written at the same time as the undo of ${which} shows as a comment until the redo`, async () => {
      const peers = await room();
      const [alice, bob, carol] = peers as [Peer, Peer, Peer];
      const others = first ? [] : [comment(carol, 2, 'other remark')];
      const parent = comment(alice, 0, 'remark');
      flush(peers);
      hold();
      expect(alice.room.session.undo()).toBe(true);
      const reply = comment(bob, 1, 'reply', parent);
      flush(peers);
      release();
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...others, reply]));
        expect(sorted(markerIds(packageOf(peer)))).toEqual(sorted([...others, reply]));
      }
      expectConverged(peers);
      // Every comment action works on the reply while its parent is away.
      for (const done of [true, false]) {
        expect(setPackageCommentResolved(carol.store, reply, done).ok).toBe(true);
        flush(peers);
      }
      expect(alice.room.session.redo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...others, parent, reply]));
        expectNoOrphans(peer);
      }
      expectConverged(peers);
      const dave = await expectSavedAndJoined(peers);
      expectEditable([alice, carol, dave]);
    });

    test(`a redo of a reply after an undo of ${which} brings the reply back as a comment`, async () => {
      const peers = await room();
      const [alice, bob, carol] = peers as [Peer, Peer, Peer];
      const others = first ? [] : [comment(carol, 2, 'other remark')];
      const parent = comment(alice, 0, 'remark');
      const reply = comment(bob, 1, 'reply', parent);
      flush(peers);
      expect(bob.room.session.undo()).toBe(true);
      flush(peers);
      expect(alice.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) expect(commentIds(packageOf(peer))).toEqual(others);
      expect(bob.room.session.redo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...others, reply]));
        expect(sorted(markerIds(packageOf(peer)))).toEqual(sorted([...others, reply]));
      }
      expectConverged(peers);
      const erin = await expectSavedAndJoined(peers, false);
      const everyone = [...peers, erin];
      expect(alice.room.session.redo()).toBe(true);
      flush(everyone);
      for (const peer of everyone) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...others, parent, reply]));
        expectNoOrphans(peer);
      }
      expectConverged(everyone);
      expectEditable([alice, carol, erin]);
    });
  }

  for (const earlier of [false, true]) {
    const where = earlier ? ' with another thread in the parts' : '';
    test(`an undo of a reply deletion keeps the reply when a delete removed its parent${where}`, async () => {
      const peers = await room();
      const [alice, bob, carol] = peers as [Peer, Peer, Peer];
      const other = earlier ? [comment(carol, 2, 'other remark')] : [];
      const parent = comment(alice, 0, 'remark');
      const reply = comment(bob, 1, 'reply', parent);
      flush(peers);
      remove(bob, reply);
      flush(peers);
      remove(alice, parent);
      flush(peers);
      // Bob's undo brings his reply back. Alice can still undo her delete, so the reply stays.
      expect(bob.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...other, reply]));
      }
      expectConverged(peers);
      // Alice's undo brings the parent back, and the reply belongs to its thread again.
      expect(alice.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([...other, parent, reply]));
        expect(threadEntries(packageOf(peer)).filter((entry) => entry.parent)).toHaveLength(1);
        expectNoOrphans(peer);
      }
      expectConverged(peers);
      const dave = await expectSavedAndJoined(peers);
      expectEditable([alice, carol, dave]);
    });
  }

  test('a redo of a delete keeps a reply written after the undo, and an undo restores the thread', async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const other = comment(carol, 2, 'other remark');
    const parent = comment(alice, 0, 'remark');
    flush(peers);
    remove(alice, parent);
    flush(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    const reply = comment(bob, 1, 'reply', parent);
    flush(peers);
    expect(alice.room.session.redo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, reply]));
    }
    expectConverged(peers);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    for (const peer of peers) {
      expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted([other, parent, reply]));
      expectNoOrphans(peer);
    }
    expectConverged(peers);
    const dave = await expectSavedAndJoined(peers);
    expectEditable([alice, carol, dave]);
  });

  for (const [label, file, entries] of [
    ['', DANGLING_REPLY, 1],
    [' and a live entry for that parent', SEEDED_PARENT_ENTRY, 2],
  ] as const) {
    test(`an undo brings back a reply whose parent the file never held${label}`, async () => {
      const peers = await room(file);
      const [alice, , carol] = peers as [Peer, Peer, Peer];
      expect(commentIds(packageOf(alice))).toEqual(['7']);
      remove(alice, '7');
      flush(peers);
      for (const peer of peers) expect(commentIds(packageOf(peer))).toEqual([]);
      expect(alice.room.session.undo()).toBe(true);
      flush(peers);
      for (const peer of peers) {
        expect(commentIds(packageOf(peer))).toEqual(['7']);
        expect(markerIds(packageOf(peer))).toEqual(['7']);
        expect(threadEntries(packageOf(peer))).toContainEqual({
          paraId: '0000000E',
          parent: '0000000F',
        });
        expect(threadEntries(packageOf(peer))).toHaveLength(entries);
      }
      expectConverged(peers);
      const dave = await expectSavedAndJoined(peers, false);
      expect(commentIds(packageOf(dave))).toEqual(['7']);
      expect(carol.room.session.status()).toBe('ready');
    });
  }
});
