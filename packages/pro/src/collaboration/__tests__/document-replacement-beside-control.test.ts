/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Text and breaks that replace a selection directly before a content control (`w:sdt`, CT_SdtRun,
// ECMA-376 Part 1, §17.5.2.31) stay outside it on both peers, also when a peer edits that control.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('replacement-beside-control', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const BODY =
  `<w:p>${run('PName')}<w:sdt><w:sdtPr><w:richText/></w:sdtPr>` +
  `<w:sdtContent>${run('Ada')}</w:sdtContent></w:sdt></w:p><w:p>${run('end')}</w:p>`;

async function peers(mode: 'edit' | 'suggest', body = BODY) {
  const pair = await harness.pair(zipDocument(body));
  const [alice, bob] = [pair.alice, pair.bob].map((peer, index) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    editor.surface!.setAuthor(['Alice', 'Bob'][index]!);
    return editor;
  }) as [Editor, Editor];
  alice.surface!.setEditingMode(mode);
  const converge = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
    const [left, right] = [alice, bob].map((editor) => editor.surface!.session.currentPackage());
    expect(packageFingerprint(right!)).toBe(packageFingerprint(left!));
    expect(saveReopenDigest(right!)).toEqual(saveReopenDigest(left!));
    // A refused journal realigns quietly, so agreement alone does not prove that the edit landed.
    expect(pair.alice.room.session.statusSnapshot().failureCount).toBe(0);
    expect(pair.bob.room.session.statusSnapshot().failureCount).toBe(0);
  };
  return { pair, alice, bob, converge };
}

function select(editor: Editor, anchor: number, head = anchor) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: anchor },
    head: { paragraphId, offset: head },
  });
}

/**
 * The first paragraph, or with `body` all paragraphs and `¶` between them: a control in `[]`, a
 * revision in `<>`, a line break as `/`, and `°` before hidden text.
 */
async function shape(editor: Editor, body = false): Promise<string> {
  const files = unzipSync(new Uint8Array(await editor.save()));
  const xml = strFromU8(files['word/document.xml']!);
  return (
    xml
      .slice(xml.indexOf('<w:body>'), body ? xml.lastIndexOf('</w:p>') : xml.indexOf('</w:p>'))
      .match(/<[^>]*>|[^<]+/g) ?? []
  )
    .map((part) => {
      if (!part.startsWith('<')) return part;
      if (/^<\/?w:sdt>$/.test(part)) return part.includes('/') ? ']' : '[';
      if (/^<w:(ins|del) /.test(part)) return part.startsWith('<w:ins') ? '<+' : '<-';
      if (/^<\/w:(ins|del)>$/.test(part)) return '>';
      if (part === '<w:vanish/>') return '°';
      if (part === '</w:p>') return '¶';
      return part === '<w:br/>' ? '/' : '';
    })
    .join('');
}

test.each([
  ['edit', 'PBo/b[Ad!a]'],
  ['suggest', 'P<-Name><+Bo/b>[Ad!a]'],
] as const)('a peer that types in the control, %s', async (mode, expected) => {
  const { pair, alice, bob, converge } = await peers(mode);
  pair.pause();
  select(alice, 1, 5);
  for (const letter of 'Bo') alice.surface!.type(letter);
  select(bob, 7);
  bob.surface!.type('!');
  pair.bob.room.session.flushPendingJournals();
  alice.surface!.insertLineBreak();
  alice.surface!.type('b');
  pair.alice.room.session.flushPendingJournals();
  pair.resume();
  converge();
  const merged = await shape(bob);
  expect(merged).toBe(expected);
  while (alice.surface!.state().canUndo) alice.surface!.undo();
  converge();
  expect(await shape(bob)).toBe('PName[Ad!a]');
  while (alice.surface!.state().canRedo) alice.surface!.redo();
  converge();
  expect(await shape(bob)).toBe(merged);
});

test('a peer that removes the control while text goes on before it', async () => {
  const { alice, bob, converge } = await peers('edit');
  select(alice, 1, 5);
  for (const letter of 'Bo') alice.surface!.type(letter);
  converge();
  select(bob, 4);
  expect(bob.surface!.contentControls.remove(bob.surface!.contentControls.atCaret()!.id)).toBe(
    true
  );
  converge();
  alice.surface!.type('X');
  converge();
  expect(await shape(alice)).toBe('PBoXAda');
});

test.each([
  ['edit', 'PBoX¶[Ada]¶end'],
  ['suggest', 'P<-Name><+BoX>¶[Ada]¶end'],
] as const)('a peer that moves the control to a new paragraph, %s', async (mode, expected) => {
  const { pair, alice, bob, converge } = await peers(mode);
  pair.pause();
  select(alice, 1, 5);
  for (const letter of 'Bo') alice.surface!.type(letter);
  pair.alice.room.session.flushPendingJournals();
  select(bob, 5);
  bob.surface!.splitParagraph();
  pair.bob.room.session.flushPendingJournals();
  alice.surface!.type('X');
  pair.resume();
  converge();
  expect(await shape(alice, true)).toBe(expected);
  while (alice.surface!.state().canUndo) alice.surface!.undo();
  converge();
  expect(await shape(bob, true)).toBe('PName¶[Ada]¶end');
});

test.each([
  ['edit', 'a°dX!Y'],
  ['suggest', 'a°d<+X>!<+Y>'],
] as const)('peers that type after hidden text (§17.3.2.41), %s', async (mode, merged) => {
  const body = `<w:p>${run('a')}<w:r><w:rPr><w:vanish/></w:rPr><w:t>d</w:t></w:r></w:p>`;
  const { alice, bob, converge } = await peers(mode, body);
  select(alice, 2);
  alice.surface!.type('X');
  converge();
  select(bob, 3);
  bob.surface!.type('!');
  converge();
  select(alice, 4);
  alice.surface!.type('Y');
  converge();
  expect(await shape(bob)).toBe(merged);
  alice.surface!.undo();
  converge();
  expect(await shape(bob)).toBe(merged.replace(/Y|<\+Y>/, ''));
  alice.surface!.redo();
  converge();
  expect(await shape(bob)).toBe(merged);
});

test('a peer that types in the placeholder after a replaced temporary control (§17.5.2.43)', async () => {
  const control = (content: string, properties: string) =>
    `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
  const body = `<w:p>${control(run('x') + control(run('mn'), '<w:temporary/>'), '<w:richText/>')}${control(
    run('Hint'),
    '<w:showingPlcHdr/><w:text/>'
  )}</w:p>`;
  const { pair, alice, bob, converge } = await peers('edit', body);
  pair.pause();
  select(alice, 1, 3);
  for (const letter of 'Bo') alice.surface!.type(letter);
  pair.alice.room.session.flushPendingJournals();
  select(bob, 5);
  bob.surface!.type('!');
  pair.bob.room.session.flushPendingJournals();
  pair.resume();
  converge();
  expect(await shape(alice)).toBe('[xBo][!]');
  while (alice.surface!.state().canUndo) alice.surface!.undo();
  converge();
  expect(await shape(bob)).toBe('[x[mn]][!]');
});
