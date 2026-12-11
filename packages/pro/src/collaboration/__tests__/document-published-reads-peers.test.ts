/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A collaborator's edit lays out in the scheduler's own task, not in the task that applies it.
//
// Chrome reads the snapshot, `can()`, and `isActive()` when it hears the remote change. Those
// reads answer from the last finished layout, so the remote task does not also run the pass.
// A command still runs the pass first, so it edits at the carried caret. Both participants must
// converge, survive save and reopen, and keep working through concurrent edits, deletion of the
// paragraph that holds the caret, and undo and redo.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('published-reads-room', { offlineEditing: true });
const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const body = Array.from({ length: 40 }, (_, index) => p(`Paragraph ${index}`)).join('');
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function pending(editor: DocxEditorInstance): boolean {
  const surface = editor.surface!;
  return surface.publishedLayout().revision !== surface.session.packageRevision();
}

function textOf(editor: DocxEditorInstance, index: number): string {
  const id = editor.surface!.session.paragraphIds()[index]!;
  return editor.getParagraphText(id)?.text ?? '';
}

function caret(editor: DocxEditorInstance, index: number, offset: number): void {
  const blockId = editor.surface!.session.paragraphIds()[index]!;
  const result = editor.exec({
    type: 'setSelection',
    range: { anchor: { blockId, offset }, head: { blockId, offset } },
  });
  expect(result.ok).toBe(true);
}

test('remote edits lay out in their own task and both participants converge', async () => {
  const peers = await harness.pair(zipDocument(body));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    }) as DocxEditorInstance;
    editors.push(editor);
    return editor;
  }) as [DocxEditorInstance, DocxEditorInstance];
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const settle = async () => {
    for (let i = 0; i < 4; i += 1) await tick();
  };
  const converged = async () => {
    sync();
    await settle();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(pending(alice)).toBe(false);
    expect(pending(bob)).toBe(false);
  };

  await converged();
  // Bob's caret sits inside "Paragraph 5". Alice types before it in the same paragraph.
  caret(bob, 5, 5);
  caret(alice, 5, 0);
  alice.exec({ type: 'insertText', text: 'ABC ' });
  sync();
  expect(textOf(bob, 5)).toBe('ABC Paragraph 5');
  expect(pending(bob)).toBe(true);
  const before = bob.snapshot();
  bob.can({ type: 'toggleList', kind: 'bullet' });
  bob.isActive({ type: 'toggleList', kind: 'bullet' });
  expect(pending(bob)).toBe(true);
  let notified = 0;
  const off = bob.on('selectionChange', () => {
    notified += 1;
  });
  await settle();
  off();
  expect(pending(bob)).toBe(false);
  expect(notified).toBeGreaterThan(0);
  // The pass carried Bob's caret past Alice's text, and the snapshot shows it.
  expect(bob.snapshot()).not.toBe(before);
  expect(bob.snapshot().selectionRange?.head.offset).toBe(9);
  await converged();

  // A command right after a remote edit runs the pass first and types at the carried caret.
  caret(alice, 5, 0);
  alice.exec({ type: 'insertText', text: 'Z' });
  sync();
  expect(pending(bob)).toBe(true);
  bob.snapshot();
  expect(bob.exec({ type: 'insertText', text: 'X' }).ok).toBe(true);
  expect(textOf(bob, 5)).toBe('ZABC ParagXraph 5');
  await converged();

  // Concurrent: Alice deletes the paragraph that holds Bob's caret while Bob types elsewhere.
  caret(bob, 20, 3);
  bob.exec({ type: 'insertText', text: 'b' });
  const doomed = alice.surface!.session.paragraphIds()[20]!;
  const next = alice.surface!.session.paragraphIds()[21]!;
  alice.exec({
    type: 'setSelection',
    range: { anchor: { blockId: doomed, offset: 0 }, head: { blockId: next, offset: 0 } },
  });
  const count = alice.surface!.session.paragraphIds().length;
  alice.surface!.deleteSelection();
  expect(alice.surface!.session.paragraphIds().length).toBe(count - 1);
  sync();
  expect(bob.surface!.session.paragraphIds().length).toBe(count - 1);
  expect(pending(bob)).toBe(true);
  // Reads while the pass is pending name a caret paragraph that may be gone; none throws.
  bob.snapshot();
  bob.can({ type: 'toggleList', kind: 'bullet' });
  bob.isActive({ type: 'toggleList', kind: 'bullet' });
  await converged();
  expect(bob.snapshot().page.total).toBe(bob.surface!.layout().pages.length);

  // Undo and redo on the remote side reach Bob through the same deferred route.
  alice.exec({ type: 'undo' });
  await converged();
  alice.exec({ type: 'redo' });
  await converged();
  bob.exec({ type: 'undo' });
  await converged();
  expect(textOf(alice, 5)).toBe(textOf(bob, 5));
}, 60_000);
