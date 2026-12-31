/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `w:fldSimple` (CT_SimpleField, ECMA-376 Part 1 §17.16.19) holds its result as children. In a
// shared room, a replaced match keeps a tracked object in that result for both participants.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('replace-field-object-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (result: string) =>
  `<w:fldSimple w:instr=" DOCPROPERTY Client ">${result}</w:fldSimple>`;
const SYMBOL =
  '<w:ins w:id="9" w:author="Ada" w:date="2026-01-05T10:00:00Z"><w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r></w:ins>';

function mount(
  document: Uint8Array,
  modules: Parameters<typeof createDocxEditor>[0]['modules'] = []
) {
  const container = globalThis.document.createElement('div');
  const editor = createDocxEditor({ container, document, modules });
  editors.push(editor);
  return editor;
}

const xmlOf = (editor: Editor) => serializeOoxmlPart(editor.surface!.session.part());

test('a replaced field match keeps a tracked object for both participants', async () => {
  const peers = await harness.pair(
    zipDocument(
      `<w:p>${run('One ')}${field(run('cat') + SYMBOL)}${run('.')}</w:p>` +
        `<w:p>${run('Two ')}${field(run('dog'))}${run('.')}</w:p>`
    )
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return mount(peer.room.document, [collaborationModule({ session: peer.room.session })]);
  }) as [Editor, Editor];
  const expectBoth = (text: string) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
    for (const editor of [alice, bob, mount(writeOoxmlPackage(left))]) {
      expect(xmlOf(editor)).toContain('w:sym');
      expect(editor.findMatches('cat')).toHaveLength(1);
      expect(editor.findMatches(text)).toHaveLength(1);
    }
  };
  const replace = (editor: Editor, query: string, text: string) =>
    editor.exec({ type: 'replaceMatch', match: editor.findMatches(query)[0]!, text });

  // Both participants replace while apart: only the field that holds plain text changes.
  peers.pause();
  expect(replace(alice, 'cat', 'bird')).toMatchObject({ ok: false, code: 'unsupported' });
  expect(replace(alice, 'dog', 'fish')).toEqual({ ok: true, changed: true });
  expect(replace(bob, 'cat', 'horse')).toMatchObject({ ok: false, code: 'unsupported' });
  peers.resume();
  expectBoth('fish');

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth('dog');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth('fish');
});
