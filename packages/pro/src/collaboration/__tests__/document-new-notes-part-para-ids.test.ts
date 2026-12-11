/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A notes part that one participant creates (`w:footnotes` CT_Footnotes, ECMA-376 Part 1
// §17.11.15; `w:endnotes` CT_Endnotes, §17.11.8), and each note that a participant adds to
// it (`w:footnote` / `w:endnote` CT_FtnEdn, §17.11.10 / §17.11.2), saves with the same
// `w14:paraId` and `w14:textId` on every replica, as body paragraphs do.
import { afterEach, describe, expect, setSystemTime, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('new-notes-part-para-ids', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
  setSystemTime();
});

let now = 1_800_000_000_000;
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

function mount(document_: Uint8Array, peer?: Parameters<typeof collaborationModule>[0]): Editor {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: document_,
    modules: peer ? [collaborationModule(peer)] : [],
  });
  editors.push(editor);
  return editor;
}

const SOURCE = () =>
  zipDocument(
    '<w:p><w:r><w:t xml:space="preserve">Alpha beta gamma delta</w:t></w:r></w:p><w:sectPr/>'
  );

async function pair(bytes = SOURCE()) {
  const peers = await harness.pair(bytes);
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer.room.document, { session: peer.room.session });
  }) as [Editor, Editor];
  function synced() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
  }
  return { alice, bob, synced, pause: peers.pause, resume: peers.resume };
}

/** Insert a note in the first body paragraph at `offset`; the caret moves into the note. */
function insertNote(editor: Editor, offset: number, noteKind: 'footnote' | 'endnote'): void {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
  later();
  expect(editor.exec({ type: 'insertNote', noteKind }).ok).toBe(true);
}

function leaveNote(editor: Editor): void {
  editor.surface!.exitNote?.();
}

async function noteParts(editor: Editor): Promise<Record<string, string>> {
  const files = unzipSync(new Uint8Array(await editor.save()));
  const parts: Record<string, string> = {};
  for (const [name, bytes] of Object.entries(files)) {
    if (/^word\/(footnotes|endnotes)\.xml$/.test(name)) parts[name] = strFromU8(bytes);
  }
  return parts;
}

/** Each `<w:p>` start tag, so a test can check that every paragraph carries both ids. */
function paragraphTags(xml: string): string[] {
  return [...xml.matchAll(/<w:p\b[^>]*>/g)].map((match) => match[0]);
}

function expectIdentified(xml: string): void {
  const tags = paragraphTags(xml);
  expect(tags.length).toBeGreaterThan(0);
  for (const tag of tags) {
    expect(tag).toMatch(/\bw14:paraId="[0-9A-F]{8}"/);
    expect(tag).toMatch(/\bw14:textId="[0-9A-F]{8}"/);
  }
}

describe('a notes part that one participant creates', () => {
  test('saves the same paragraph ids on both replicas, for footnotes and endnotes', async () => {
    const { alice, bob, synced } = await pair();
    insertNote(alice, 5, 'footnote');
    later();
    expect(alice.exec({ type: 'insertText', text: 'Foot' }).ok).toBe(true);
    leaveNote(alice);
    insertNote(alice, 11, 'endnote');
    later();
    expect(alice.exec({ type: 'insertText', text: 'End' }).ok).toBe(true);
    leaveNote(alice);
    synced();

    const left = await noteParts(alice);
    const right = await noteParts(bob);
    expect(Object.keys(left).sort()).toEqual(['word/endnotes.xml', 'word/footnotes.xml']);
    expect(Object.keys(right).sort()).toEqual(Object.keys(left).sort());
    for (const [name, xml] of Object.entries(left)) {
      expectIdentified(xml);
      expect(right[name]).toBe(xml);
    }
  });

  test('gives a later note the same ids on both replicas', async () => {
    const { alice, bob, synced } = await pair();
    insertNote(alice, 5, 'footnote');
    leaveNote(alice);
    synced();
    insertNote(bob, 11, 'footnote');
    leaveNote(bob);
    synced();
    const left = await noteParts(alice);
    expectIdentified(left['word/footnotes.xml']!);
    expect(paragraphTags(left['word/footnotes.xml']!)).toHaveLength(4);
    expect(await noteParts(bob)).toEqual(left);
  });

  test('keeps its ids after undo and redo of the creation, and after reopen', async () => {
    const { alice, bob, synced } = await pair();
    insertNote(alice, 5, 'footnote');
    leaveNote(alice);
    synced();
    const created = await noteParts(alice);

    later();
    while (alice.exec({ type: 'undo' }).ok) later();
    synced();
    expect(await noteParts(bob)).toEqual(await noteParts(alice));

    later();
    while (alice.exec({ type: 'redo' }).ok) later();
    synced();
    const redone = await noteParts(alice);
    expect(redone).toEqual(created);
    expect(await noteParts(bob)).toEqual(redone);

    const reopened = mount(new Uint8Array(await bob.save()));
    expect(await noteParts(reopened)).toEqual(redone);
  });

  test('reaches a participant who was offline when it was created', async () => {
    const { alice, bob, synced, pause, resume } = await pair();
    pause();
    insertNote(alice, 5, 'endnote');
    later();
    expect(alice.exec({ type: 'insertText', text: 'End' }).ok).toBe(true);
    leaveNote(alice);
    synced();
    expect(await noteParts(bob)).toEqual({});
    resume();
    synced();
    const left = await noteParts(alice);
    expectIdentified(left['word/endnotes.xml']!);
    expect(await noteParts(bob)).toEqual(left);
  });

  test('converges when both participants add the first footnote while apart', async () => {
    const { alice, bob, synced, pause, resume } = await pair();
    pause();
    insertNote(alice, 5, 'footnote');
    leaveNote(alice);
    insertNote(bob, 16, 'footnote');
    leaveNote(bob);
    synced();
    resume();
    synced();
    const left = await noteParts(alice);
    expect(Object.keys(left)).toEqual(['word/footnotes.xml']);
    expectIdentified(left['word/footnotes.xml']!);
    expect(await noteParts(bob)).toEqual(left);
  });

  test('gives a converted note the same ids on both replicas', async () => {
    const { alice, bob, synced } = await pair();
    insertNote(alice, 5, 'footnote');
    leaveNote(alice);
    synced();
    later();
    expect(alice.exec({ type: 'convertAllNotes', fromKind: 'footnote' }).ok).toBe(true);
    synced();
    const left = await noteParts(alice);
    expectIdentified(left['word/endnotes.xml']!);
    expect(await noteParts(bob)).toEqual(left);
  });
});
