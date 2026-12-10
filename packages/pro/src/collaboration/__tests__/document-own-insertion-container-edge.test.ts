/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Typing over your own pending insertion at the edge of a content control, on two
// collaborating editors in suggesting mode.
//
// The typed text replaces the author's own insertion (`w:ins`, ECMA-376 Part 1 §17.13.5.18)
// inside the content control (`w:sdt`, §17.5.2.31). Each test checks that both peers keep the
// text inside the control, converge on the same tree, and save the same document.

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { bodyStoryRoot, paragraphTextOf, storyParagraphs } from '@docx-editor.dev/core/store';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('own-insertion-container-edge', { offlineEditing: true });
const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const BODY =
  `<w:p>${run('Head ')}<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent>` +
  `<w:ins w:id="7" w:author="Alice" w:date="2026-09-01T00:00:00Z">${run('ABC')}</w:ins>` +
  `${run('XY')}</w:sdtContent></w:sdt>${run('abc')}</w:p><w:sectPr/>`;

function mount(peer: Peer, author: string): DocxEditorInstance {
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
  expect(editor.exec({ type: 'setEditingMode', mode: 'suggesting' }).ok).toBe(true);
  return editor;
}

async function room() {
  const peers = await harness.pair(zipDocument(BODY));
  const alice = mount(peers.alice, 'Alice');
  const bob = mount(peers.bob, 'Bob');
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

function text(editor: DocxEditorInstance): string {
  const pkg = editor.surface!.session.currentPackage();
  const part = pkg.parts.get(pkg.mainDocumentPart)!;
  return paragraphTextOf(part, storyParagraphs(bodyStoryRoot(part)!)[0]!.id) ?? '';
}

/** The visible text inside the content control. */
function inControl(editor: DocxEditorInstance): string {
  const pkg = editor.surface!.session.currentPackage();
  const xml = serializeOoxmlPart(pkg.parts.get(pkg.mainDocumentPart)!);
  const content = /<w:sdtContent>(.*?)<\/w:sdtContent>/s.exec(xml)?.[1] ?? '';
  return [...content.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map((run) => run[1]).join('');
}

function typeOver(editor: DocxEditorInstance): void {
  select(editor, 5, 8);
  for (const character of 'TWO') editor.surface!.type(character);
}

test('the replacement replicates inside the control and survives save and reopen', async () => {
  const { alice, bob, sync } = await room();
  typeOver(alice);
  sync();
  for (const editor of [alice, bob]) {
    expect(text(editor)).toBe('Head TWOXYabc');
    expect(inControl(editor)).toBe('TWOXY');
    // One new insertion, not the old one with its old date.
    const pkg = editor.surface!.session.currentPackage();
    const xml = serializeOoxmlPart(pkg.parts.get(pkg.mainDocumentPart)!);
    expect(xml.match(/<w:ins [^>]*>/g)?.length).toBe(1);
    expect(xml).not.toContain('2026-09-01');
  }
});

test('concurrent typing at the control edge converges with the replacement inside', async () => {
  const { peers, alice, bob, sync } = await room();
  peers.pause();
  typeOver(alice);
  // Bob types where the control ends.
  select(bob, 10);
  expect(bob.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  peers.resume();
  sync();
  expect(text(alice)).toBe('Head TWOXYZabc');
  expect(inControl(alice)).toStartWith('TWOXY');
});

test("a peer's strike of the old text while the author retypes it converges", async () => {
  const { peers, alice, bob, sync } = await room();
  peers.pause();
  typeOver(alice);
  select(bob, 5, 8);
  expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  peers.resume();
  sync();
  expect(inControl(alice)).toContain('TWO');
  expect(text(alice)).toBe(text(bob));
});

for (const action of ['accept', 'reject'] as const) {
  test(`the peer can ${action} the replacement`, async () => {
    const { alice, bob, sync } = await room();
    typeOver(alice);
    sync();
    expect(bob.exec({ type: 'resolveAllReviewChanges', action }).ok).toBe(true);
    sync();
    const expected = action === 'accept' ? 'Head TWOXYabc' : 'Head XYabc';
    for (const editor of [alice, bob]) expect(text(editor)).toBe(expected);
    expect(inControl(alice)).toBe(action === 'accept' ? 'TWOXY' : 'XY');
  });
}

test('undo and redo of the replacement replicate', async () => {
  const { alice, bob, sync } = await room();
  typeOver(alice);
  sync();
  for (let step = 0; step < 3; step += 1) expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  sync();
  expect(text(bob)).toBe('Head ABCXYabc');
  expect(inControl(bob)).toBe('ABCXY');
  for (let step = 0; step < 3; step += 1) expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  sync();
  expect(text(bob)).toBe('Head TWOXYabc');
  expect(inControl(bob)).toBe('TWOXY');
});
