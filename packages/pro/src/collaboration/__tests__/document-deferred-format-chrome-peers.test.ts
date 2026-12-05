/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A peer's whole-document format reaches the other editor, whose later pages finish in a
// background pass. That editor's chrome reads when it hears the remote change, from pages that
// still show the text before the format. When the background pass publishes, the editor must
// notify again, so the last state its chrome hears is the state of the text. Both participants
// must converge and survive save and reopen through concurrent typing, undo, and redo.
// `b` (Bold), CT_OnOff; ECMA-376 Part 1, 17.3.2.1.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { setDeferredLayoutForTest } from '../../../../core/src/editor/surface-deferred-layout.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('deferred-format-chrome-room', { offlineEditing: true });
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

const BOLD = { type: 'toggleMark', mark: 'bold' } as const;

function body(): string {
  const parts: string[] = [];
  for (let index = 0; index < 160; index += 1) {
    parts.push(`<w:p><w:r><w:t>Paragraph ${index}</w:t></w:r></w:p>`);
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

test('a peer hears the bold state a remote whole-document format leaves', async () => {
  const peers = await harness.pair(zipDocument(body()));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    containers.push(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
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
  // What Bob's chrome reads each time it hears his editor, a microtask after the event.
  const heard: boolean[] = [];
  const read = () => queueMicrotask(() => heard.push(bob.isActive(BOLD)));
  const offs = [bob.on('change', read), bob.on('selectionChange', read)];
  try {
    await converged();
    expect(bob.snapshot().page.total).toBeGreaterThan(12);
    expect(bob.exec({ type: 'selectAll' }).ok).toBe(true);
    expect(alice.exec({ type: 'selectAll' }).ok).toBe(true);

    expect(alice.exec(BOLD).ok).toBe(true);
    heard.length = 0;
    await converged();
    expect(bob.isActive(BOLD)).toBe(true);
    expect(bob.snapshot().formatting?.bold).toBe(true);
    expect(heard.at(-1)).toBe(true);

    // Undo and redo on the remote side reach Bob through the same background route.
    heard.length = 0;
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    await converged();
    expect(bob.isActive(BOLD)).toBe(false);
    expect(heard.at(-1)).toBe(false);
    heard.length = 0;
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    await converged();
    expect(heard.at(-1)).toBe(true);

    // Concurrent: Bob types and selects everything while Alice clears bold over her copy, which
    // lacks Bob's text. After sync only Bob's typed text stays bold, so the selection is mixed.
    const first = bob.surface!.session.paragraphIds()[0]!;
    bob.surface!.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 0 },
    });
    bob.surface!.insertPlainText('Typed ');
    expect(bob.exec({ type: 'selectAll' }).ok).toBe(true);
    expect(alice.exec(BOLD).ok).toBe(true);
    heard.length = 0;
    await converged();
    expect(bob.isActive(BOLD)).toBe(false);
    expect(heard.at(-1)).toBe(false);
  } finally {
    for (const off of offs) off();
  }
}, 60_000);
