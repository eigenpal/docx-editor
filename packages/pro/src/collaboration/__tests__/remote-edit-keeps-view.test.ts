/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A peer's edit above the reader's view moves the reader's caret to another page. The view
// stays on the content the reader is looking at: a peer's change never scrolls to the caret.
// The reader's own edits still bring the caret into view.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('remote-edit-keeps-view-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  harness.cleanup();
});

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const BODY = Array.from({ length: 160 }, (_, index) => p(`Line ${String(index)} of the text`)).join(
  ''
);

/** An editor in a scroller with a supplied viewport: happy-dom reports zero layout. */
function mount(document: Uint8Array, session: never): { editor: Editor; scroller: HTMLElement } {
  const scroller = globalThis.document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  globalThis.document.body.append(scroller);
  const container = globalThis.document.createElement('div');
  scroller.append(container);
  Object.defineProperty(scroller, 'clientHeight', { value: 600, configurable: true });
  Object.defineProperty(scroller, 'scrollHeight', {
    get: () => container.offsetHeight || Number.parseFloat(container.style.height) || 0,
    configurable: true,
  });
  const editor = createDocxEditor({
    container,
    document,
    modules: [collaborationModule({ session })],
  });
  cleanups.push(() => {
    editor.destroy();
    scroller.remove();
  });
  return { editor, scroller };
}

/** CSS pixels per layout point, read from the painted surface height. */
function scaleOf(editor: Editor, scroller: HTMLElement): number {
  const pages = editor.surface!.layout().pages;
  const last = pages[pages.length - 1]!;
  return scroller.scrollHeight / (last.box.y + last.box.height);
}

/** The page that holds the caret. */
const caretPage = (editor: Editor): number => editor.getCurrentPage('caret');

/** The page at the top of the view. */
function pageInView(editor: Editor, scroller: HTMLElement): number {
  const top = scroller.scrollTop / scaleOf(editor, scroller);
  const pages = editor.surface!.layout().pages;
  const page = pages.find((candidate) => candidate.box.y + candidate.box.height > top);
  return (page ?? pages[pages.length - 1]!).index;
}

test("a peer's edit above the view does not scroll the reader to the caret", async () => {
  const peers = await harness.pair(zipDocument(BODY));
  peers.alice.detach();
  peers.bob.detach();
  const alice = mount(peers.alice.room.document, peers.alice.room.session as never);
  const bob = mount(peers.bob.room.document, peers.bob.room.session as never);
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.editor.surface!.layout();
    bob.editor.surface!.layout();
  };
  const pages = alice.editor.surface!.layout().pages;
  expect(pages.length).toBeGreaterThan(5);

  // Alice puts her caret on page 2, and then scrolls to a later page without a click.
  const ids = alice.editor.surface!.session.paragraphIds();
  const caretAt = { paragraphId: ids[45]!, offset: 2 };
  alice.editor.focus();
  alice.editor.surface!.setSelection({ anchor: caretAt, head: caretAt });
  // The click paints and brings the caret into view before the reader scrolls away.
  await new Promise((resolve) => setTimeout(resolve, 30));
  const before = caretPage(alice.editor);
  const scale = scaleOf(alice.editor, alice.scroller);
  alice.scroller.scrollTop = pages[pages.length - 2]!.box.y * scale;
  alice.scroller.dispatchEvent(new Event('scroll'));
  await new Promise((resolve) => setTimeout(resolve, 30));
  const reading = pageInView(alice.editor, alice.scroller);
  expect(reading).toBeGreaterThan(before + 1);

  // Bob inserts a page of paragraphs at the start.
  const first = bob.editor.surface!.session.paragraphIds()[0]!;
  bob.editor.surface!.setSelection({
    anchor: { paragraphId: first, offset: 0 },
    head: { paragraphId: first, offset: 0 },
  });
  for (let index = 0; index < 30; index += 1) bob.editor.exec({ type: 'insertText', text: 'x' });
  for (let index = 0; index < 30; index += 1) bob.editor.surface!.splitParagraph();
  flush();
  await new Promise((resolve) => setTimeout(resolve, 30));
  flush();

  // Alice's caret moved to a later page. Her view stays on the line she reads: it moves
  // down by about the inserted page, and it does not go back to the caret.
  expect(caretPage(alice.editor)).toBeGreaterThan(before);
  const kept = pageInView(alice.editor, alice.scroller);
  expect(kept).toBeGreaterThanOrEqual(reading);
  expect(kept).toBeLessThanOrEqual(reading + 2);

  // Alice's own typing still brings the caret into view.
  alice.editor.exec({ type: 'insertText', text: 'q' });
  flush();
  await new Promise((resolve) => setTimeout(resolve, 30));
  expect(Math.abs(pageInView(alice.editor, alice.scroller) - caretPage(alice.editor))).toBeLessThan(
    2
  );
});
