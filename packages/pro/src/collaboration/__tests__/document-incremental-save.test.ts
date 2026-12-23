/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Saves reuse the written form of paragraphs and table rows from earlier saves, and a save in
// progress keeps the document it captured. Two collaborating editors must still save the same
// bytes after concurrent edits, a deletion, an undo, and a remote edit that lands mid-save.
import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { readOoxmlPackage, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('incremental-save-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${paragraph(text)}</w:tc>`;
const BODY =
  paragraph('Alpha') +
  paragraph('Bravo') +
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>` +
  `<w:tr>${cell('Cell one')}</w:tr><w:tr>${cell('Cell two')}</w:tr></w:tbl>` +
  paragraph('Charlie') +
  '<w:sectPr/>';

async function room(body = BODY) {
  const peers = await harness.pair(zipDocument(body));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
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
  const caretAt = (editor: Editor, index: number, offset: number) => {
    const paragraphId = editor.surface!.session.paragraphIds()[index]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset },
    });
  };
  return { alice, bob, sync, caretAt, pause: peers.pause, resume: peers.resume };
}

function documentXml(bytes: Uint8Array | ArrayBuffer): string {
  return strFromU8(unzipSync(new Uint8Array(bytes))['word/document.xml']!);
}

/** Both peers save, agree, and match what a save of the reopened file writes. */
async function expectSameSaves(alice: Editor, bob: Editor): Promise<string> {
  const [left, right] = await Promise.all([alice.save(), bob.save()]);
  const xml = documentXml(left);
  expect(documentXml(right)).toBe(xml);
  const reopened = readOoxmlPackage(new Uint8Array(left));
  if (!reopened.ok) throw new Error(reopened.reason);
  expect(documentXml(writeOoxmlPackage(reopened.package))).toBe(xml);
  return xml;
}

test('peers save the same bytes through concurrent edits, deletion, and undo', async () => {
  const { alice, bob, sync, caretAt } = await room();
  // The first saves leave every paragraph and row written once.
  await expectSameSaves(alice, bob);

  caretAt(alice, 0, 5);
  alice.surface!.type(' one');
  caretAt(bob, 2, 8);
  bob.surface!.type(' edited');
  sync();
  let xml = await expectSameSaves(alice, bob);
  expect(xml).toContain('Alpha one');
  expect(xml).toContain('Cell one edited');

  // Bob deletes a paragraph's text while Alice types in another one.
  const bravo = bob.surface!.session.paragraphIds()[1]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: bravo, offset: 0 },
    head: { paragraphId: bravo, offset: 5 },
  });
  bob.surface!.deleteSelection();
  caretAt(alice, 4, 7);
  alice.surface!.type(' two');
  sync();
  xml = await expectSameSaves(alice, bob);
  expect(xml).not.toContain('Bravo');
  expect(xml).toContain('Charlie two');

  alice.surface!.undo();
  sync();
  xml = await expectSameSaves(alice, bob);
  expect(xml).toContain('>Charlie<');
  expect(xml).toContain('Alpha one');
});

/** The text of each paragraph in document order, read from the XML alone. */
function paragraphTexts(xml: string): string[] {
  return [...xml.matchAll(/<w:p[ >].*?<\/w:p>/gs)].map(([paragraphXml]) =>
    [...paragraphXml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map(([, text]) => text).join('')
  );
}

// An edit in a nested table makes a new outer row (CT_Row, ECMA-376 Part 1, 17.4.78). The save
// then reuses what it knows of the other nested rows and of the paragraphs after the table.
test('peers save the same nested table through concurrent edits, undo, and redo', async () => {
  const inserted = (text: string, author: string) =>
    `<w:p><w:ins w:id="7" w:author="${author}"><w:r><w:t>${text}</w:t></w:r></w:ins></w:p>`;
  const rows = Array.from({ length: 12 }, (_, at) => `Row ${at}`);
  // Rows 2 and 9 hold changes of two authors on one id. The save gives the second a new id.
  const content = (text: string, at: number) =>
    at === 2 ? inserted(text, 'Ann') : at === 9 ? inserted(text, 'Ben') : paragraph(text);
  const table = (inner: string) =>
    `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid>${inner}</w:tbl>`;
  const nested = rows.map((text, at) => `<w:tr><w:tc><w:tcPr/>${content(text, at)}</w:tc></w:tr>`);
  const { alice, bob, sync, caretAt, pause, resume } = await room(
    paragraph('Before') +
      table(
        `<w:tr><w:tc><w:tcPr/>${table(nested.join(''))}${paragraph('Note')}${paragraph('End')}</w:tc></w:tr>`
      ) +
      paragraph('After') +
      '<w:sectPr/>'
  );
  const texts = ['Before', ...rows, 'Note', 'End', 'After'];
  const typeAt = (editor: Editor, from: string, added: string) => {
    const index = texts.indexOf(from);
    caretAt(editor, index, from.length);
    editor.surface!.type(added);
    texts[index] = from + added;
  };
  const expectSaved = async () => {
    const xml = await expectSameSaves(alice, bob);
    expect(paragraphTexts(xml)).toEqual(texts);
    const changes = [...xml.matchAll(/<w:ins [^>]*>/g)].map(([tag]) => tag);
    expect(changes.map((tag) => /w:author="(\w+)"/.exec(tag)![1])).toEqual(['Ann', 'Ben']);
    const ids = changes.map((tag) => /w:id="(-?\d+)"/.exec(tag)![1]);
    expect(ids[0]).toBe('7');
    expect(ids[1]).not.toBe('7');
  };
  await expectSaved();

  // Neither peer has the other's edit when it types.
  pause();
  typeAt(alice, 'Row 3', ' alice');
  typeAt(bob, 'Row 10', ' bob');
  sync();
  resume();
  await expectSaved();

  // Undo takes back only the edit of the peer that asks for it.
  alice.surface!.undo();
  sync();
  texts[texts.indexOf('Row 3 alice')] = 'Row 3';
  await expectSaved();
  alice.surface!.redo();
  sync();
  texts[texts.indexOf('Row 3')] = 'Row 3 alice';
  await expectSaved();

  typeAt(bob, 'End', ' of cell');
  sync();
  await expectSaved();
});

test('a save in progress keeps its document when a remote edit arrives', async () => {
  const { alice, bob, sync, caretAt } = await room();
  await expectSameSaves(alice, bob);

  // A local edit first, so this save has work to do rather than repeating the last result.
  caretAt(alice, 4, 7);
  alice.surface!.type(' local');
  const steps = alice.surface!.saveSteps();
  let next = steps.next();
  expect(next.done).toBe(false);
  caretAt(bob, 0, 5);
  bob.surface!.type(' remote');
  sync();
  expect(alice.surface!.session.storyText({ kind: 'body' })).toContain('Alpha remote');

  while (!next.done) next = steps.next();
  const captured = documentXml(next.value);
  expect(captured).toContain('Charlie local');
  expect(captured).not.toContain('Alpha remote');
  const xml = await expectSameSaves(alice, bob);
  expect(xml).toContain('Alpha remote');
  expect(xml).toContain('Charlie local');
});
