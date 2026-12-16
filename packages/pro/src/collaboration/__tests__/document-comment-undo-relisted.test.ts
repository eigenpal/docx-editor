/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An undo of a new comment at the same time as another participant lists the comment again.
//
// The author undoes the comment (`w:comment`, `CT_Comment`, ECMA-376 Part 1, 17.13.4.2) while
// another participant deletes it and undoes that delete. Neither sees the other's edits until
// they connect again. Every replica must then show the comment whole: with its text, its
// markers, and a thread that accepts a resolve.

import { describe, expect, test } from 'bun:test';
import { setPackageCommentText } from '@docx-editor.dev/core/store';
import {
  comment,
  commentIds,
  COMMENTS_PART,
  expectConverged,
  expectEditable,
  expectNoOrphans,
  expectSavedAndJoined,
  flush,
  hold,
  packageOf,
  release,
  remove,
  room,
  sorted,
  walk,
  stopCapturing,
  type Peer,
} from './document-comment-undo-support.ts';

/** The text of each comment, by comment id. */
function commentTexts(peer: Peer): Record<string, string> {
  const texts: Record<string, string> = {};
  const part = packageOf(peer).parts.get(COMMENTS_PART);
  if (!part) return texts;
  walk(part.root, (node) => {
    if (node.kind !== 'comment') return;
    const id = node.attributes.find((entry) => entry.localName === 'id')?.value ?? '';
    let text = '';
    walk(node, (inner) => {
      if (inner.kind === 'textValue') text += inner.value;
    });
    texts[id] = text;
  });
  return texts;
}

function expectWhole(peers: readonly Peer[], texts: Record<string, string>): void {
  for (const peer of peers) {
    expect(sorted(commentIds(packageOf(peer)))).toEqual(sorted(Object.keys(texts)));
    expect(commentTexts(peer)).toEqual(texts);
    expectNoOrphans(peer);
  }
  expectConverged(peers);
}

describe('an undo of a new comment while another participant lists it again', () => {
  for (const kind of ['reply', 'comment'] as const) {
    for (const first of ['the undo', 'the delete'] as const) {
      test(`a ${kind}, with ${first} first, shows whole on every replica`, async () => {
        const peers = await room();
        const [alice, bob] = peers as [Peer, Peer, Peer];
        const parent = comment(alice, 0, 'remark');
        flush(peers);
        const target =
          kind === 'reply' ? comment(bob, 0, 'answer', parent) : comment(bob, 1, 'answer');
        flush(peers);
        const texts = { [parent]: 'remark', [target]: 'answer' };
        hold();
        if (first === 'the undo') {
          expect(bob.room.session.undo()).toBe(true);
          flush(peers);
        }
        remove(alice, target);
        expect(alice.room.session.undo()).toBe(true);
        flush(peers);
        if (first === 'the delete') {
          expect(bob.room.session.undo()).toBe(true);
          flush(peers);
        }
        release();
        flush(peers);
        expectWhole(peers, texts);
        // The author's redo and a second undo leave one whole comment too.
        expect(bob.room.session.redo()).toBe(true);
        flush(peers);
        expectWhole(peers, texts);
        expect(bob.room.session.undo()).toBe(true);
        flush(peers);
        expectWhole(peers, texts);
        const dave = await expectSavedAndJoined(peers);
        expect(commentTexts(dave)).toEqual(texts);
        expectEditable([alice, bob, dave]);
      });
    }
  }

  test("after another participant's edit of the text, an undo of that edit shows the first text", async () => {
    const peers = await room();
    const [alice, bob, carol] = peers as [Peer, Peer, Peer];
    const target = comment(bob, 1, 'answer');
    flush(peers);
    stopCapturing(carol);
    expect(setPackageCommentText(carol.store, target, 'changed').ok).toBe(true);
    flush(peers);
    stopCapturing(carol);
    hold();
    expect(bob.room.session.undo()).toBe(true);
    remove(alice, target);
    expect(alice.room.session.undo()).toBe(true);
    flush(peers);
    release();
    flush(peers);
    expectWhole(peers, { [target]: 'changed' });
    expect(carol.room.session.undo()).toBe(true);
    flush(peers);
    expectWhole(peers, { [target]: 'answer' });
    await expectSavedAndJoined(peers);
    expectEditable(peers);
  });

  test('an undo and a redo with no other participant bring the comment text back', async () => {
    const peers = await room();
    const [alice, bob] = peers as [Peer, Peer, Peer];
    const parent = comment(alice, 0, 'remark');
    flush(peers);
    const reply = comment(bob, 0, 'answer', parent);
    flush(peers);
    expect(bob.room.session.undo()).toBe(true);
    flush(peers);
    expectWhole(peers, { [parent]: 'remark' });
    expect(bob.room.session.redo()).toBe(true);
    flush(peers);
    expectWhole(peers, { [parent]: 'remark', [reply]: 'answer' });
    await expectSavedAndJoined(peers);
    expectEditable(peers);
  });
});
