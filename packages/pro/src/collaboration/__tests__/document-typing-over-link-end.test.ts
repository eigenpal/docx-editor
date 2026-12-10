/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Typing over the end of a hyperlink, on two collaborating editors.
//
// Every letter typed over the link's last characters stays in the link (`w:hyperlink`,
// `CT_Hyperlink`, ECMA-376 Part 1 §17.16.22). Each test checks that both peers keep the text
// in the link, converge on the same tree, and save the same document.

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { bodyStoryRoot, paragraphTextOf, storyParagraphs } from '@docx-editor.dev/core/store';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('typing-over-link-end', { offlineEditing: true });
const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const BODY =
  `<w:p>${run('Head ')}<w:hyperlink w:anchor="target">${run('see teh')}</w:hyperlink>` +
  `${run(' cat')}</w:p><w:sectPr/>`;

type Mode = 'editing' | 'suggesting';

function mount(peer: Peer, author: string, mode: Mode): DocxEditorInstance {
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
  expect(editor.exec({ type: 'setEditingMode', mode }).ok).toBe(true);
  return editor;
}

async function room(mode: Mode) {
  const peers = await harness.pair(zipDocument(BODY));
  const alice = mount(peers.alice, 'Alice', mode);
  const bob = mount(peers.bob, 'Bob', mode);
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const a = alice.surface!.session.currentPackage();
    const b = bob.surface!.session.currentPackage();
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
  };
  return { peers, alice, bob, sync };
}

function select(editor: DocxEditorInstance, start: number, end = start): void {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
}

function xmlOf(editor: DocxEditorInstance): string {
  const pkg = editor.surface!.session.currentPackage();
  return serializeOoxmlPart(pkg.parts.get(pkg.mainDocumentPart)!);
}

function text(editor: DocxEditorInstance): string {
  const pkg = editor.surface!.session.currentPackage();
  const part = pkg.parts.get(pkg.mainDocumentPart)!;
  return paragraphTextOf(part, storyParagraphs(bodyStoryRoot(part)!)[0]!.id) ?? '';
}

/** The visible text inside the link, struck text removed. */
function inLink(editor: DocxEditorInstance): string {
  const content = /<w:hyperlink[^>]*>(.*?)<\/w:hyperlink>/s.exec(xmlOf(editor))?.[1] ?? '';
  return [...content.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((run) => run[1]).join('');
}

/** The visible text of every link in the paragraph, struck text removed. */
function linkedText(editor: DocxEditorInstance): string {
  return [...xmlOf(editor).matchAll(/<w:hyperlink[^>]*>(.*?)<\/w:hyperlink>/gs)]
    .map((found) =>
      [...found[1]!.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((run) => run[1]).join('')
    )
    .join('');
}

function typeOver(editor: DocxEditorInstance, letters = 'the'): void {
  select(editor, 9, 12);
  for (const letter of letters) editor.surface!.type(letter);
}

for (const mode of ['editing', 'suggesting'] as const) {
  test(`the typed text replicates inside the link and survives save and reopen (${mode})`, async () => {
    const { alice, bob, sync } = await room(mode);
    typeOver(alice);
    sync();
    for (const editor of [alice, bob]) expect(inLink(editor)).toBe('see the');
  });

  test(`a peer's edit between the letters keeps them in the link (${mode})`, async () => {
    const { alice, bob, sync } = await room(mode);
    typeOver(alice, 't');
    sync();
    // Bob types before the link, which moves Alice's caret.
    select(bob, 0);
    expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    sync();
    for (const letter of 'he') alice.surface!.type(letter);
    sync();
    for (const editor of [alice, bob]) expect(inLink(editor)).toBe('see the');
    expect(xmlOf(bob)).toContain('Z');
  });

  test(`concurrent typing at the link end converges (${mode})`, async () => {
    const { peers, alice, bob, sync } = await room(mode);
    peers.pause();
    typeOver(alice);
    // Bob places a caret at the link end and types: his text goes after the link.
    select(bob, 12);
    expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    peers.resume();
    sync();
    // Bob's letter and Alice's word met at one point. The merge may hold the link in two
    // `w:hyperlink` elements around Bob's letter, but every letter Alice typed stays linked.
    expect(linkedText(alice).replace(/teh/, '')).toContain('the');
    expect(text(alice)).toBe(text(bob));
  });

  test(`undo and redo of the typed text replicate (${mode})`, async () => {
    const { alice, bob, sync } = await room(mode);
    const before = xmlOf(bob);
    typeOver(alice);
    sync();
    const after = xmlOf(bob);
    for (let step = 0; step < 4 && xmlOf(alice) !== before; step += 1) alice.exec({ type: 'undo' });
    sync();
    expect(inLink(bob)).toBe('see teh');
    for (let step = 0; step < 4 && xmlOf(alice) !== after; step += 1) alice.exec({ type: 'redo' });
    sync();
    expect(inLink(bob)).toBe('see the');
  });

  test(`undo at a caret placed at the link end ends the continuation (${mode})`, async () => {
    const { alice, bob, sync } = await room(mode);
    select(alice, 12);
    alice.surface!.type('a');
    alice.exec({ type: 'undo' });
    alice.surface!.type('b');
    sync();
    for (const editor of [alice, bob]) expect(inLink(editor)).toBe('see teh');
    expect(text(bob)).toBe('Head see tehb cat');
  });
}

for (const action of ['accept', 'reject'] as const) {
  test(`the peer can ${action} the suggested replacement`, async () => {
    const { alice, bob, sync } = await room('suggesting');
    typeOver(alice);
    sync();
    expect(bob.exec({ type: 'resolveAllReviewChanges', action }).ok).toBe(true);
    sync();
    for (const editor of [alice, bob]) {
      expect(inLink(editor)).toBe(action === 'accept' ? 'see the' : 'see teh');
      expect(xmlOf(editor)).not.toMatch(/<w:(ins|del) /);
    }
  });
}
