/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Shared by comment-edit-focus-peers.test.tsx and its Vue twin. One participant closes a comment
// edit while another adds or deletes comments of the thread. The remote change moves no focus,
// and the closed edit still finds the button of its comment.

import { afterEach, describe, expect, setDefaultTimeout, test } from 'bun:test';
import { collaborationModule, reviewModule } from '../../index.ts';
import {
  actionsOf,
  commentSteps,
  onActions,
  recordButtonSearches,
  threadDocument,
  type FocusAdapter,
} from '../../__tests__/review-comment-focus-cases.ts';
import { createPeerHarness } from './document-peer-support';
import { packageFingerprint, saveReopenDigest } from './document-support';
import {
  mountRemoteEditor,
  remoteKeyOf,
  unmountRemoteEditors,
} from './review-rail-remote-support.ts';

// Each test mounts a whole editor, and some mount two.
setDefaultTimeout(60_000);

/** The collaboration tests both adapters run. */
export function describeCommentFocusPeers(name: string, adapter: FocusAdapter): void {
  const harness = createPeerHarness('comment-edit-focus-peers', { offlineEditing: true });
  let stop = () => {};
  afterEach(() => {
    stop();
    adapter.cleanup();
    unmountRemoteEditors();
    harness.cleanup();
  });

  describe(`comment edit focus with a peer (${name})`, () => {
    const { step } = adapter;
    const { frames, openEdit, cancel, save, field } = commentSteps(adapter);

    async function open() {
      const pair = await harness.pair(threadDocument(6));
      pair.alice.detach();
      pair.bob.detach();
      const { container, editor: alice } = await adapter.mount(pair.alice.room.document, [
        reviewModule(),
        collaborationModule({ session: pair.alice.room.session }),
      ]);
      const bob = mountRemoteEditor(pair.bob);
      const flush = () => {
        pair.bob.room.session.flushPendingJournals();
        pair.alice.room.session.flushPendingJournals();
      };
      const converged = () => {
        flush();
        const packages = [alice, bob].map((editor) => editor.surface!.session.currentPackage());
        expect(packageFingerprint(packages[0]!)).toBe(packageFingerprint(packages[1]!));
        expect(saveReopenDigest(packages[0]!)).toEqual(saveReopenDigest(packages[1]!));
      };
      return { pair, container, alice, bob, flush, converged };
    }

    test('a remote reply leaves the open edit focused, and a save finds its button', async () => {
      const { container, alice, bob, flush, converged } = await open();
      await openEdit(container, 'Reply 3.');
      const recorder = recordButtonSearches();
      stop = recorder.restore;
      await step(() => {
        expect(bob.replyToReviewItem(remoteKeyOf(bob, 'Root comment.'), 'From Bob.').ok).toBe(true);
        flush();
      });
      await frames();
      expect(recorder.work.searches).toBe(0);
      stop();
      expect(document.activeElement).toBe(field(container));

      await save(container, 'Edited by Alice.');
      await frames();
      expect(document.activeElement).toBe(actionsOf(container, 'Edited by Alice.'));
      converged();

      await step(() => alice.exec({ type: 'undo' }));
      await frames();
      expect(actionsOf(container, 'Reply 3.')).not.toBeNull();
      converged();
      await step(() => alice.exec({ type: 'redo' }));
      await frames();
      expect(actionsOf(container, 'Edited by Alice.')).not.toBeNull();
      expect(actionsOf(container, 'From Bob.')).not.toBeNull();
      converged();
    });

    test('a comment that a peer deletes as its edit closes moves no focus', async () => {
      const { container, bob, flush, converged } = await open();
      await openEdit(container, 'Reply 3.');
      await step(() => {
        cancel(container);
        expect(bob.deleteReviewItem(remoteKeyOf(bob, 'Reply 3.')).ok).toBe(true);
        flush();
      });
      await frames();
      expect(container.querySelectorAll('[data-testid="review-reply"]')).toHaveLength(5);
      expect(onActions()).toBe(false);
      converged();
    });

    test('changes held during a disconnect give focus to no other comment', async () => {
      const { pair, container, bob, flush, converged } = await open();
      await openEdit(container, 'Reply 3.');
      pair.pause();
      expect(bob.deleteReviewItem(remoteKeyOf(bob, 'Reply 5.')).ok).toBe(true);
      expect(bob.replyToReviewItem(remoteKeyOf(bob, 'Root comment.'), 'Offline reply.').ok).toBe(
        true
      );
      flush();
      await save(container, 'Offline edit.');
      await frames();
      const button = actionsOf(container, 'Offline edit.');
      expect(document.activeElement).toBe(button);
      await step(() => {
        flush();
        pair.resume();
      });
      await frames();
      expect(actionsOf(container, 'Offline reply.')).not.toBeNull();
      const current = actionsOf(container, 'Offline edit.');
      // React keeps the button, so it keeps the focus. A card that keeps its button in Vue does
      // too. Only a card that mounted again can lose the focus, and then nothing else takes it.
      if (name === 'React') expect(current).toBe(button);
      const mountedAgain = current !== button;
      const lost = mountedAgain && document.activeElement === document.body;
      if (!lost) expect(document.activeElement).toBe(current);
      converged();
    });
  });
}
