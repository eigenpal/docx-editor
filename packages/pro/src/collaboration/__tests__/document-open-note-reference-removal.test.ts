/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Bob deletes the reference of the note that Alice edits (footnoteReference, CT_FtnEdnRef;
// ECMA-376 Part 1, 17.11.14). Deleting the reference deletes the note, so Alice's open note
// closes to the body. Her text in that note lands nowhere, and both editors converge.
import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, W, R, REL, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { REMOVED_NOTE } from '../../../../core/src/editor/surface-note-ops.ts';

const harness = createPeerHarness('open-note-reference-removal', { offlineEditing: true });
const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
const consoleError = console.error;
let errors: unknown[][] = [];
afterEach(() => {
  console.error = consoleError;
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

/** A bookmark and a stale REF to it (ECMA-376 Part 1, §17.16.5.51), after the citations. */
const STALE_REF =
  '<w:p><w:bookmarkStart w:id="9" w:name="Target"/><w:r><w:t>New title</w:t></w:r>' +
  '<w:bookmarkEnd w:id="9"/></w:p><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> REF Target </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Old title</w:t></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';

/** "Alpha" cites footnote 1 and "Beta" cites footnote 2, at offset 4. */
function fixture(extra = ''): Uint8Array {
  const cite = (id: number, text: string) =>
    `<w:p><w:r><w:t>${text}</w:t></w:r><w:r><w:rPr><w:vertAlign w:val="superscript"/></w:rPr>` +
    `<w:footnoteReference w:id="${id}"/></w:r></w:p>`;
  const note = (id: number, text: string) =>
    `<w:footnote w:id="${id}"><w:p><w:r><w:footnoteRef/></w:r>` +
    `<w:r><w:t xml:space="preserve"> ${text}</w:t></w:r></w:p></w:footnote>`;
  return zipDocument(cite(1, 'Alpha') + cite(2, 'Beta') + extra + '<w:sectPr/>', {
    overrides:
      '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/footnotes" Target="footnotes.xml"/></Relationships>`,
    extraXml: {
      'word/footnotes.xml': `<w:footnotes xmlns:w="${W}">${note(1, 'One.')}${note(2, 'Two.')}</w:footnotes>`,
    },
  });
}

interface Mounted {
  readonly editor: DocxEditorInstance;
  readonly container: HTMLElement;
}

function mount(peer: Peer, author: string): Mounted {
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
  return { editor, container };
}

async function start(extra = '') {
  const peers = await harness.pair(fixture(extra));
  const alice = mount(peers.alice, 'Alice');
  const bob = mount(peers.bob, 'Bob');
  errors = [];
  console.error = (...args: unknown[]) => errors.push(args);
  // Alice opens footnote 2 and puts the caret after " Tw".
  expect(alice.editor.surface!.enterNote('footnote:2')).toBe(true);
  const note = noteParagraphId(alice.editor, 'footnote:2');
  alice.editor.surface!.setSelection({
    anchor: { paragraphId: note, offset: 4 },
    head: { paragraphId: note, offset: 4 },
  });
  return { peers, alice, bob };
}

function noteParagraphId(editor: DocxEditorInstance, scopeId: string): string {
  const note = editor
    .surface!.layout()
    .pages.flatMap((page) => page.footnotes?.notes ?? [])
    .find((candidate) => candidate.scopeId === scopeId);
  const fragment = note?.fragments.find((block) => block.kind === 'paragraph');
  if (!fragment || fragment.kind !== 'paragraph') throw Error(`${scopeId} is missing`);
  return fragment.paragraphId;
}

/** Bob deletes the reference of footnote 2 in "Beta". */
function deleteReference(bob: Mounted): void {
  const beta = bob.editor.surface!.session.paragraphIds()[1]!;
  bob.editor.surface!.setSelection({
    anchor: { paragraphId: beta, offset: 4 },
    head: { paragraphId: beta, offset: 5 },
  });
  expect(bob.editor.exec({ type: 'deleteText' }).ok).toBe(true);
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

function texts(editor: DocxEditorInstance): string {
  const session = editor.surface!.session;
  return `${session.bodyText()}\n${session.storyText({ kind: 'notesPart', noteKind: 'footnote' }) ?? ''}`;
}

async function expectClosedAndConverged(
  rooms: readonly Peer[],
  alice: Mounted,
  bob: Mounted,
  typed: string
): Promise<void> {
  await settle();
  for (const peer of rooms) peer.room.session.flushPendingJournals();
  const a = alice.editor.surface!.session.currentPackage();
  const b = bob.editor.surface!.session.currentPackage();
  expect(packageFingerprint(a)).toBe(packageFingerprint(b));
  expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
  expect(alice.editor.surface!.activeScope()).toEqual({ kind: 'body' });
  for (const editor of [alice.editor, bob.editor]) {
    expect(texts(editor)).toContain('One.');
    expect(texts(editor)).not.toContain('Two');
    expect(texts(editor)).not.toContain(typed);
  }
  // Save and reopen keeps the same document.
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: await alice.editor.save(),
    modules: [reviewModule()],
  });
  editors.push(reopened);
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(saveReopenDigest(a));
  expect(errors).toEqual([]);
}

test('a keystroke in the same task as the remote deletion writes nowhere', async () => {
  const { peers, alice, bob } = await start();
  deleteReference(bob);
  // The deletion reached Alice in this task. Her note closes before the next task.
  expect(() => alice.editor.surface!.type('Q')).not.toThrow();
  await expectClosedAndConverged([peers.alice, peers.bob], alice, bob, 'Q');
});

test('typing in the note while the deletion is in flight converges', async () => {
  const { peers, alice, bob } = await start();
  peers.pause();
  deleteReference(bob);
  alice.editor.surface!.type('Q');
  expect(texts(alice.editor)).toContain('TwQo.');
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  peers.resume();
  await expectClosedAndConverged([peers.alice, peers.bob], alice, bob, 'Q');
});

test('a reconnect after offline edits on both sides converges', async () => {
  const { peers, alice, bob } = await start();
  peers.pause();
  deleteReference(bob);
  alice.editor.surface!.type('QQ');
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  // Bob's editor goes away and his session reconnects, then the held updates arrive.
  bob.editor.destroy();
  const bobPeer = await harness.remount(peers.bob);
  const rejoined = mount(bobPeer, 'Bob');
  peers.resume();
  await expectClosedAndConverged([peers.alice, bobPeer], alice, rejoined, 'QQ');
});

function compositionEvent(type: string, data = ''): CompositionEvent {
  const event = new CompositionEvent(type, { bubbles: true });
  Object.defineProperty(event, 'data', { value: data, configurable: true });
  return event;
}

test('a composition in the note when the deletion arrives commits nowhere', async () => {
  const { peers, alice, bob } = await start();
  const pages = alice.container.querySelector<HTMLElement>('.docx-pages')!;
  pages.focus();
  const note = noteParagraphId(alice.editor, 'footnote:2');
  alice.editor.surface!.setSelection({
    anchor: { paragraphId: note, offset: 4 },
    head: { paragraphId: note, offset: 4 },
  });
  // One composing step the way a browser performs it, in the text node the caret is in.
  const node = document.getSelection()!.focusNode as Text;
  expect(node.parentElement!.closest('[data-docx-note]')).not.toBeNull();
  const head = node.data;
  pages.dispatchEvent(compositionEvent('compositionstart'));
  pages.dispatchEvent(compositionEvent('compositionupdate', '가'));
  node.data = head + '가';
  document.getSelection()!.setBaseAndExtent(node, node.data.length, node, node.data.length);
  pages.dispatchEvent(new InputEvent('input', { bubbles: true, data: '가' }));

  // Bob's deletion reaches Alice in the middle of the composition.
  deleteReference(bob);
  await settle();
  pages.dispatchEvent(compositionEvent('compositionend', '가'));
  await expectClosedAndConverged([peers.alice, peers.bob], alice, bob, '가');
});

test('a field update in the same task as the remote deletion is refused once and writes nothing', async () => {
  const { peers, alice, bob } = await start(STALE_REF);
  const surface = alice.editor.surface!;
  const revision = surface.session.packageRevision();
  deleteReference(bob);
  // The deletion reached Alice in this task: the commit guard refuses the update before it runs.
  const result = alice.editor.exec({ type: 'updateFields', scope: 'document' });
  expect(result).toMatchObject({ ok: false, reason: REMOVED_NOTE });
  expect(surface.state().lastRejection).toBe(REMOVED_NOTE);
  // The deletion is the only change: the update wrote nothing.
  expect(await documentXml(alice.editor)).toContain('Old title');
  expect(surface.session.packageRevision()).toBeGreaterThan(revision);
  await expectClosedAndConverged([peers.alice, peers.bob], alice, bob, 'Q');
  expect(await documentXml(alice.editor)).toContain('Old title');
  expect(await documentXml(bob.editor)).toContain('Old title');
});

async function documentXml(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}
