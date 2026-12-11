/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A list level with a custom zero-padded number format (`w:numFmt w:val="custom"` with
// `w:format`, CT_NumFmt; ECMA-376 Part 1, 17.9.17), written inside `mc:AlternateContent`. Both
// participants show the padded markers after inserts, a concurrent deletion, undo, and redo,
// and a save keeps the wrapper and its format.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('list-custom-number-format-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const NUMBERING =
  `<w:numbering xmlns:w="${W}" xmlns:mc="${MC}" xmlns:w14="${W14}" mc:Ignorable="w14">` +
  '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/>' +
  '<mc:AlternateContent><mc:Choice Requires="w14">' +
  '<w:numFmt w:val="custom" w:format="0001, 0002, 0003, ..."/></mc:Choice>' +
  '<mc:Fallback><w:numFmt w:val="decimal"/></mc:Fallback></mc:AlternateContent>' +
  '<w:lvlText w:val="[%1]"/><w:pPr><w:ind w:left="1440" w:hanging="1080"/></w:pPr></w:lvl>' +
  '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
const item = (text: string) =>
  '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

function markersOf(editor: Editor): string[] {
  return editor
    .surface!.layout()
    .pages.flatMap((page) =>
      page.fragments.flatMap((fragment) =>
        fragment.kind === 'paragraph' && fragment.marker ? [fragment.marker.text] : []
      )
    );
}

test('custom number format markers converge and survive save', async () => {
  const body = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].map(item).join('') + '<w:sectPr/>';
  const peers = await harness.pair(
    zipDocument(body, {
      overrides:
        '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>',
      documentRels:
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rIdNum" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
      extraXml: { 'word/numbering.xml': NUMBERING },
    })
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
  const padded = (count: number) =>
    Array.from({ length: count }, (_, index) => `[${String(index + 1).padStart(4, '0')}]`);
  const converged = (count: number) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    for (const editor of [alice, bob]) expect(markersOf(editor)).toEqual(padded(count));
  };
  const caret = (editor: Editor, index: number, offset: number) => {
    const paragraphId = editor.surface!.session.paragraphIds()[index]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset },
    });
  };

  converged(5);
  caret(alice, 0, 2);
  alice.surface!.splitParagraph();
  converged(6);

  // Concurrent: Alice splits an item while Bob joins two later items.
  caret(alice, 2, 2);
  alice.surface!.splitParagraph();
  const later = bob.surface!.session.paragraphIds()[4]!;
  const next = bob.surface!.session.paragraphIds()[5]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: later, offset: 0 },
    head: { paragraphId: next, offset: 0 },
  });
  bob.surface!.deleteSelection();
  converged(6);

  alice.surface!.undo();
  converged(5);
  alice.surface!.redo();
  converged(6);

  const saved = strFromU8(unzipSync(bob.surface!.session.save())['word/numbering.xml']!);
  expect(saved).toContain('<mc:Choice Requires="w14">');
  expect(saved).toContain('<w:numFmt w:format="0001, 0002, 0003, ..." w:val="custom"/>');
});
