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
  // Remote passes run in their own task, and the layout notice is a microtask after it.
  for (let i = 0; i < 4; i += 1) await new Promise((resolve) => setTimeout(resolve, 5));
}

/** The insertion card's place, as the editor computes it now. */
function placement(editor: Editor): string {
  const card = editor.getReviewItems().find((item) => item.kind === 'revision');
  return `${card?.pageIndex ?? 'none'}:${card?.anchorY ?? 'none'}`;
}

test('a peer rail follows a late card that a remote edit moves', async () => {
  const peers = await harness.pair(zipDocument(body()));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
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
