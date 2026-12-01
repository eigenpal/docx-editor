/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A double click on a note reference (footnoteReference, CT_FtnEdnRef; ECMA-376 Part 1,
// 17.11.14) opens the note on two collaborating editors.
//
// The gesture is local: it only chooses Alice's editing scope. Bob's concurrent edit of the
// note text must still reach Alice, and Alice's typing in the note she opened must reach Bob.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import type { SemanticPosition } from '@docx-editor.dev/core/layout';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, R, REL, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('note-reference-double-click', { offlineEditing: true });
const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function fixture(): Uint8Array {
  const body =
    '<w:p><w:r><w:t>Body text</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>' +
    '<w:footnoteReference w:id="1"/></w:r></w:p>';
  const notes =
    `<w:footnotes xmlns:w="${W}"><w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r>` +
    '<w:r><w:t xml:space="preserve"> Note text.</w:t></w:r></w:p></w:footnote></w:footnotes>';
  return zipDocument(body + '<w:sectPr/>', {
    overrides:
      '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
    extraXml: { 'word/footnotes.xml': notes },
  });
}

function mount(peer: Peer, author: string): { editor: DocxEditorInstance; container: HTMLElement } {
  peer.detach();
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    author,
    modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  expect(editor.surface).toBeDefined();
  // happy-dom has no layout: put the pages layer at the client origin.
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 1000, bottom: 2000, width: 1000, height: 2000 }),
  });
  return { editor, container };
}

/** Two presses and clicks on the note reference, as a fast mouse double click sends them. */
function doubleClickReference(container: HTMLElement): void {
  const init = {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: 120,
    clientY: 100,
  };
  for (const detail of [1, 2]) {
    const ref = container.querySelector<HTMLElement>('[data-docx-note-ref]')!;
    ref.dispatchEvent(new PointerEvent('pointerdown', init));
    ref.dispatchEvent(new PointerEvent('pointerup', init));
    container
      .querySelector<HTMLElement>('.docx-pages')!
      .dispatchEvent(new MouseEvent('click', { ...init, detail }));
  }
  container
    .querySelector<HTMLElement>('.docx-pages')!
    .dispatchEvent(new MouseEvent('dblclick', { ...init, detail: 2 }));
}

function noteParagraphId(editor: DocxEditorInstance): string {
  const note = editor
    .surface!.layout()
    .pages.flatMap((page) => page.footnotes?.notes ?? [])
    .find((candidate) => candidate.scopeId === 'footnote:1');
  const fragment = note?.fragments.find((block) => block.kind === 'paragraph');
  if (!fragment || fragment.kind !== 'paragraph') throw Error('footnote 1 is missing');
  return fragment.paragraphId;
}

function noteAt(editor: DocxEditorInstance, offset: number): SemanticPosition {
  return { paragraphId: noteParagraphId(editor), offset };
}

function footnotes(editor: DocxEditorInstance): string {
  return editor.surface!.session.storyText({ kind: 'notesPart', noteKind: 'footnote' }) ?? '';
}

test('a double click opens the note while the other participant edits its text', async () => {
  const peers = await harness.pair(fixture());
  const alice = mount(peers.alice, 'Alice');
  const bob = mount(peers.bob, 'Bob').editor;
  const errors: unknown[][] = [];
  const consoleError = console.error;
  console.error = (...args: unknown[]) => errors.push(args);
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const a = alice.editor.surface!.session.currentPackage();
    const b = bob.surface!.session.currentPackage();
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
  };
  try {
    // Bob types in the note while Alice double clicks its reference.
    expect(bob.surface!.enterNote('footnote:1')).toBe(true);
    peers.pause();
    const end = noteAt(bob, ' Note text'.length + 1);
    bob.surface!.setSelection({ anchor: end, head: end });
    bob.surface!.type(' Bob');
    doubleClickReference(alice.container);
    expect(alice.editor.surface!.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    peers.resume();
    sync();
    expect(footnotes(alice.editor)).toContain('Note text Bob.');
    expect(alice.editor.surface!.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });

    // Alice types in the note she opened, and Bob receives it.
    const start = noteAt(alice.editor, 1);
    alice.editor.surface!.setSelection({ anchor: start, head: start });
    alice.editor.surface!.type('A');
    sync();
    expect(footnotes(bob)).toContain('A Note text Bob.');
    expect(errors).toEqual([]);
  } finally {
    console.error = consoleError;
  }
});
