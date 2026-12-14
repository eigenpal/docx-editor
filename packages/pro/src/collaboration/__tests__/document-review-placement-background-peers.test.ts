/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A peer's edit near the top moves a review card on a late page of the other editor. That
// editor lays out the pages after the screen in a background pass, which moves no revision and
// no caret. Its rail must still read the card's new place when that pass publishes. Both
// participants must converge and survive save and reopen through undo, redo, and concurrent
// edits. The card anchors on an insertion, `ins` (CT_RunTrackChange; ECMA-376 Part 1,
// 17.13.5.18).
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { setDeferredLayoutForTest } from '../../../../core/src/editor/surface-deferred-layout.ts';
import { pinCommentDraft } from '../../review/comment-draft-target.ts';
import { reviewModule } from '../../index.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('review-placement-background-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
let restoreDeferredLayout: () => void;
beforeEach(() => {
  restoreDeferredLayout = setDeferredLayoutForTest(1, 0);
});
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  restoreDeferredLayout();
  harness.cleanup();
});

const PARAGRAPHS = 160;

function body(): string {
  const parts: string[] = [];
  for (let index = 0; index < PARAGRAPHS; index += 1) {
    const change =
      index === PARAGRAPHS - 2
        ? '<w:ins w:id="9" w:author="Reviewer" w:date="2026-01-02T03:04:05Z">' +
          '<w:r><w:t> late change</w:t></w:r></w:ins>'
        : '';
    parts.push(`<w:p><w:r><w:t>Paragraph ${index}</w:t></w:r>${change}</w:p>`);
  }
  // Short pages exercise the real background path without thousands of tree nodes.
  return (
    parts.join('') +
    '<w:sectPr><w:pgSz w:w="12240" w:h="4000"/>' +
    '<w:pgMar w:top="720" w:bottom="720" w:left="1440" w:right="1440"/></w:sectPr>'
  );
}

/** Whether the editor's pages still show an older revision, scheduled or in the background. */
function pending(editor: Editor, container: HTMLElement): boolean {
  const surface = editor.surface!;
  return (
    container.hasAttribute('data-docx-layout-pending') ||
    surface.publishedLayout().revision !== surface.session.packageRevision()
  );
}

async function settled(editor: Editor, container: HTMLElement): Promise<void> {
  const until = Date.now() + 10_000;
  while (Date.now() < until && pending(editor, container)) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  expect(pending(editor, container)).toBe(false);
  await Promise.resolve();
}

/** The insertion card's place, as the editor computes it now. */
function placement(editor: Editor): string {
  const card = editor.getReviewItems().find((item) => item.kind === 'revision');
  return `${card?.pageIndex ?? 'none'}:${card?.anchorY ?? 'none'}`;
}

async function openPeers(content: string) {
  const peers = await harness.pair(zipDocument(content));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      author: peer === peers.alice ? 'Alice' : 'Bob',
      fonts: [],
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const settle = async () => {
    for (const [index, editor] of editors.entries()) await settled(editor, containers[index]!);
  };
  const converged = async () => {
    sync();
    await settle();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  };
  return { alice, bob, converged, sync, peers };
}

test('a peer rail follows a late card that a remote edit moves', async () => {
  const { alice, bob, converged } = await openPeers(body());
  // Bob's rail, as the review hooks build it: it reads placements only when the review
  // revision moved, and it reads at once each time it hears his editor, also mid-pass.
  let revision = bob.getReviewRevision();
  let shown = placement(bob);
  const read = () => {
    const next = bob.getReviewRevision();
    if (next === revision) return;
    revision = next;
    shown = placement(bob);
  };
  const offs = [bob.on('change', read), bob.on('selectionChange', read)];
  const splitFirst = (editor: Editor) => {
    const first = editor.surface!.session.paragraphIds()[0]!;
    editor.surface!.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 0 },
    });
    editor.surface!.splitParagraph();
  };
  try {
    await converged();
    expect(bob.snapshot().page.total).toBeGreaterThan(12);
    const start = placement(bob);
    expect(Number(start.split(':')[0])).toBeGreaterThan(8);

    // A new paragraph at the top moves the late card down.
    splitFirst(alice);
    await converged();
    const moved = placement(bob);
    expect(moved).not.toBe(start);
    expect(shown).toBe(moved);

    // Undo and redo on the remote side reach Bob through the same background route.
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    await converged();
    expect(placement(bob)).toBe(start);
    expect(shown).toBe(start);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    await converged();
    expect(shown).toBe(placement(bob));

    // Concurrent: Bob adds a paragraph at the top while Alice deletes the paragraph after the
    // card's paragraph, near the card.
    const ids = alice.surface!.session.paragraphIds();
    const last = ids[ids.length - 1]!;
    alice.surface!.setSelection({
      anchor: { paragraphId: ids[ids.length - 2]!, offset: 'Paragraph 158 late change'.length },
      head: { paragraphId: last, offset: 'Paragraph 159'.length },
    });
    splitFirst(bob);
    alice.surface!.deleteBackward();
    await converged();
    expect(shown).toBe(placement(bob));
  } finally {
    for (const off of offs) off();
  }
}, 60_000);

// A posted range must still describe the selected words (commentRangeStart and
// commentRangeEnd, CT_MarkupRange, ECMA-376 Part 1, 17.13.4.4 and 17.13.4.3).
const draftBody =
  '<w:p><w:r><w:t>Start</w:t></w:r></w:p><w:p><w:r><w:t>Look here now</w:t></w:r></w:p><w:sectPr/>';

function select(editor: Editor, index: number, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

test('the draft follows a peer split above it and publishes a comment at the moved line', async () => {
  const { alice, bob, converged } = await openPeers(draftBody);
  select(bob, 1, 5, 9);
  const target = pinCommentDraft(bob)!;
  const before = bob.getSelectionPlacement()!.anchorY;
  select(alice, 0, 0);
  alice.surface!.splitParagraph();
  await converged();
  const after = bob.getSelectionPlacement()!.anchorY;
  expect(after).toBeGreaterThan(before);
  expect(target.anchorY(after)).toBe(after);
  expect(target.submit((text) => bob.addComment(text).ok, 'A question')).toBe(true);
  target.release();
  await converged();
  expect(alice.getReviewItems()[0]?.anchorY).toBe(after);
});

test('a peer deletion cannot move the draft onto replacement text', async () => {
  const { alice, bob, sync, converged } = await openPeers(draftBody);
  select(bob, 1, 5, 9);
  const target = pinCommentDraft(bob)!;
  select(alice, 1, 5, 9);
  alice.surface!.deleteBackward();
  sync();
  expect(target.submit((text) => bob.addComment(text).ok, 'Do not post')).toBe(false);
  target.release();
  await converged();
  expect(alice.getReviewItems()).toHaveLength(0);
});

test('a peer edit before the range must not leave the comment on the old offsets', async () => {
  const { alice, bob, sync, converged } = await openPeers(draftBody);
  select(bob, 1, 5, 9);
  const target = pinCommentDraft(bob)!;
  select(alice, 1, 0);
  alice.surface!.type('Please ');
  sync();
  const posted = target.submit((text) => bob.addComment(text).ok, 'A question');
  target.release();
  await converged();
  const item = alice.getReviewItems()[0]?.item;
  expect(posted).toBe(true);
  expect(item).toMatchObject({
    kind: 'comment',
    range: { start: { offset: 12 }, end: { offset: 16 } },
  });
});

test('a backwards draft and its highlight follow reconnect, undo, and redo', async () => {
  const { alice, bob, peers, sync, converged } = await openPeers(draftBody);
  select(bob, 1, 9, 5);
  const surface = bob.surface!;
  const before = surface.state().selection;
  const target = pinCommentDraft(bob)!;
  const retained = surface.retainedSelection()!;
  const highlight = () =>
    parseFloat(
      containers[1]!.querySelector<HTMLElement>('.docx-retained-selection-rect')!.style.left
    );
  const start = highlight();
  const offsets = () => [retained.anchor.offset, retained.head.offset];
  peers.pause();
  select(alice, 1, 0);
  alice.surface!.type('Please ');
  sync();
  expect(offsets()).toEqual([9, 5]);
  peers.resume();
  await converged();
  expect(offsets()).toEqual([16, 12]);
  expect(highlight()).toBeGreaterThan(start);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converged();
  expect(offsets()).toEqual([9, 5]);
  expect(highlight()).toBeCloseTo(start);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converged();
  expect(offsets()).toEqual([16, 12]);
  expect([before.anchor.offset, before.head.offset]).toEqual([9, 5]);
  expect(target.submit((text) => bob.addComment(text).ok, 'Backwards')).toBe(true);
  target.release();
  await converged();
  expect(alice.getReviewItems()[0]?.item).toMatchObject({
    range: { start: { offset: 12 }, end: { offset: 16 } },
  });
});

test('a peer replacement of the same length cannot receive the old draft', async () => {
  const { alice, bob, peers, sync, converged } = await openPeers(draftBody);
  select(bob, 1, 5, 9);
  const target = pinCommentDraft(bob)!;
  peers.pause();
  select(alice, 1, 5, 9);
  alice.surface!.type('away');
  sync();
  peers.resume();
  await converged();
  expect(target.submit((text) => bob.addComment(text).ok, 'Do not post')).toBe(false);
  target.release();
  await converged();
  expect(alice.getReviewItems()).toHaveLength(0);
});

for (const removed of [0, 5, 9]) {
  for (const inside of [false, true]) {
    test(`a peer deletes repeated text at ${removed} with ${inside ? 'the caret inside the draft' : 'the draft selected'}`, async () => {
      const { alice, bob, sync, converged } = await openPeers(
        draftBody.replace('Look here now', 'here here here')
      );
      select(bob, 1, 9, 5);
      const target = pinCommentDraft(bob)!;
      if (inside) select(bob, 1, 7);
      select(alice, 1, removed, removed + 5);
      alice.surface!.deleteBackward();
      sync();
      const posted = target.submit((text) => bob.addComment(text).ok, 'The middle word');
      target.release();
      await converged();
      expect(posted).toBe(removed !== 5);
      if (removed === 5) expect(alice.getReviewItems()).toHaveLength(0);
      else {
        const start = removed === 0 ? 0 : 5;
        expect(alice.getReviewItems()[0]?.item).toMatchObject({
          range: { start: { offset: start }, end: { offset: start + 4 } },
        });
      }
    });
  }
}

test('a peer inserts at the exact start of a draft, then splits before the same word', async () => {
  const { alice, bob, converged } = await openPeers(draftBody);
  select(bob, 1, 5, 9);
  const target = pinCommentDraft(bob)!;
  select(alice, 1, 5);
  alice.surface!.type('right ');
  await converged();
  expect(bob.surface!.retainedSelection()).toMatchObject({
    anchor: { offset: 11 },
    head: { offset: 15 },
  });
  select(alice, 1, 11);
  alice.surface!.splitParagraph();
  await converged();
  expect(target.submit((text) => bob.addComment(text).ok, 'Still here')).toBe(true);
  target.release();
  await converged();
  const paragraphId = alice.surface!.session.paragraphIds()[2]!;
  expect(alice.getReviewItems()[0]?.item).toMatchObject({
    range: { start: { paragraphId, offset: 0 }, end: { paragraphId, offset: 4 } },
  });
});

test('a caret inside the retained range and its draft move independently on a peer insert', async () => {
  const { alice, bob, converged } = await openPeers(draftBody);
  select(bob, 1, 5, 9);
  const target = pinCommentDraft(bob)!;
  select(bob, 1, 7);
  select(alice, 1, 0);
  alice.surface!.type('Please ');
  await converged();
  const range = bob.surface!.retainedSelection()!;
  expect(bob.surface!.state().selection.head.offset).toBe(14);
  expect([range.anchor.offset, range.head.offset]).toEqual([12, 16]);
  expect(target.submit((text) => bob.addComment(text).ok, 'Still here')).toBe(true);
  target.release();
  await converged();
  expect(alice.getReviewItems()[0]?.item).toMatchObject({
    range: { start: { offset: 12 }, end: { offset: 16 } },
  });
});

test('a backward draft spans two paragraphs while the caret moves inside the second', async () => {
  const { alice, bob, converged } = await openPeers(draftBody);
  const [first, second] = bob.surface!.session.paragraphIds();
  bob.surface!.setSelection({
    anchor: { paragraphId: second!, offset: 9 },
    head: { paragraphId: first!, offset: 2 },
  });
  const target = pinCommentDraft(bob)!;
  select(bob, 1, 6);
  select(alice, 0, 0);
  alice.surface!.type('Please ');
  await converged();
  expect(target.submit((text) => bob.addComment(text).ok, 'Across paragraphs')).toBe(true);
  target.release();
  await converged();
  expect(alice.getReviewItems()[0]?.item).toMatchObject({
    range: { start: { offset: 9 }, end: { offset: 9 } },
  });
});
