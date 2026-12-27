/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A Google Docs copy pastes as separate paragraphs, list items, a line, and a table on every replica:
// while the other participant types in the same paragraph, when both paste at once, and after
// undo, redo, and a cold reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('paste-google-docs-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const line = (text: string) => `<p dir="ltr"><span>${text}</span></p>`;
const GOOGLE_DOCS_HTML =
  '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1">' +
  line('Alpha') +
  '<br />' +
  '<h2 dir="ltr"><span>Bravo</span></h2>' +
  '<p dir="ltr" style="border:solid #cc0000 0.75pt;padding:6pt"><span>Box</span>' +
  '<span style="width:100px;display:inline-block;position:relative;"></span></p>' +
  '<p dir="ltr"><hr /></p>' +
  `<ul><li dir="ltr" aria-level="1">${line('Item')}</li></ul>` +
  `<ul><li dir="ltr" role="checkbox" aria-checked="true" aria-level="1">${line('Done')}</li></ul>` +
  `<div dir="ltr"><table><colgroup><col width="72" /></colgroup><tbody><tr><td>${line('Cell')}</td></tr></tbody></table></div>` +
  line('Omega') +
  '</b>';

/** The text after the first line; the empty entry is the horizontal line. */
const BLOCKS = ['Bravo', 'Box', '', 'Item', 'Done', 'Cell', 'Omega'];

async function pairedEditors() {
  const peers = await harness.pair(
    zipDocument('<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>')
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const converged = (): string[] => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const xml = serializeOoxmlPart(right.parts.get('/word/document.xml')!);
    return (xml.match(/<w:p[ >].*?<\/w:p>/gs) ?? []).map((paragraph) =>
      (paragraph.match(/<w:t[^>]*>[^<]*/g) ?? []).map((run) => run.replace(/<[^>]*>/, '')).join('')
    );
  };
  return { alice, bob, converged, pause: peers.pause, resume: peers.resume };
}

const caret = (editor: Editor, index: number, offset: number) => {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
};

test('a Google Docs copy keeps its blocks while the peer types in the same paragraph', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  expect(converged()).toEqual(['one', 'two']);

  pause();
  caret(alice, 0, 3);
  expect(alice.surface!.pasteRich('', GOOGLE_DOCS_HTML)).toBe(true);
  caret(bob, 0, 0);
  bob.surface!.type('X');
  resume();
  const pasted = ['XoneAlpha', ...BLOCKS, 'two'];
  expect(converged()).toEqual(pasted);
  alice.surface!.undo();
  expect(converged()).toEqual(['Xone', 'two']);
  alice.surface!.redo();
  expect(converged()).toEqual(pasted);
});

test('two peers that paste a Google Docs copy at once both keep their blocks', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  pause();
  caret(alice, 0, 3);
  expect(alice.surface!.pasteRich('', GOOGLE_DOCS_HTML)).toBe(true);
  caret(bob, 1, 3);
  expect(bob.surface!.pasteRich('', GOOGLE_DOCS_HTML)).toBe(true);
  resume();
  expect(converged()).toEqual(['one', 'two'].flatMap((text) => [`${text}Alpha`, ...BLOCKS]));
});
