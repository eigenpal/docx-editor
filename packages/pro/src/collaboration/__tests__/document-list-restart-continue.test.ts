/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Restart and continue list numbering in a room. A restart mints a `w:num` with a
// `w:startOverride` on the package and moves the caret item and the later items of its list
// to it; a continue moves them back to the earlier list. Both converge with a peer that edits
// the same list, after undo and redo, and on a cold reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('list-restart-continue-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const NUMBERING =
  `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
  '<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
  '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
const item = (text: string) =>
  '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

function markersOf(editor: Editor): (string | null)[] {
  return editor
    .surface!.layout()
    .pages.flatMap((page) =>
      page.fragments.flatMap((fragment) =>
        fragment.kind === 'paragraph' ? [fragment.marker?.text ?? null] : []
      )
    );
}

function coldMarkersOf(editor: Editor): (string | null)[] {
  const cold = createDocxEditor({
    container: document.createElement('div'),
    document: editor.surface!.session.save(),
  });
  try {
    return markersOf(cold);
  } finally {
    cold.destroy();
  }
}

async function pairedEditors(body = item('one') + item('two') + item('three') + item('four')) {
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
  const converged = (): (string | null)[] => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(markersOf(bob)).toEqual(markersOf(alice));
    for (const editor of [alice, bob]) expect(markersOf(editor)).toEqual(coldMarkersOf(editor));
    return markersOf(alice);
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

test('a restart converges while a peer adds an item to the same list', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  expect(converged()).toEqual(['1.', '2.', '3.', '4.']);

  pause();
  caret(alice, 2, 0);
  expect(alice.exec({ type: 'restartListNumbering' }).ok).toBe(true);
  caret(bob, 3, 4);
  bob.surface!.splitParagraph();
  resume();
  // Bob's new item names the first list, which counts on after the restarted one.
  const merged = converged();
  expect(merged).toEqual(['1.', '2.', '1.', '2.', '3.']);

  alice.surface!.undo();
  expect(converged()).toEqual(['1.', '2.', '3.', '4.', '5.']);
  alice.surface!.redo();
  expect(converged()).toEqual(merged);
});

test('two peers restarting the list at once both keep a restart', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  pause();
  caret(alice, 1, 0);
  expect(alice.exec({ type: 'restartListNumbering' }).ok).toBe(true);
  caret(bob, 3, 0);
  expect(bob.exec({ type: 'restartListNumbering', startAt: 5 }).ok).toBe(true);
  resume();
  const merged = converged();
  // Each peer minted its own `w:num`, so both restarts survive the merge.
  expect(merged).toEqual(['1.', '1.', '2.', '5.']);
});

test('a continue converges while a peer deletes an item of the restarted list', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  caret(alice, 2, 0);
  expect(alice.exec({ type: 'restartListNumbering' }).ok).toBe(true);
  expect(converged()).toEqual(['1.', '2.', '1.', '2.']);

  pause();
  caret(alice, 2, 0);
  expect(alice.exec({ type: 'continueListNumbering' }).ok).toBe(true);
  const last = bob.surface!.session.paragraphIds()[3]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: bob.surface!.session.paragraphIds()[2]!, offset: 5 },
    head: { paragraphId: last, offset: 4 },
  });
  bob.surface!.deleteSelection();
  resume();
  expect(converged()).toEqual(['1.', '2.', '3.']);
});

test("undoing a restart keeps the instance a peer's new item names", async () => {
  const { alice, bob, converged } = await pairedEditors();
  caret(alice, 2, 0);
  expect(alice.exec({ type: 'restartListNumbering' }).ok).toBe(true);
  expect(converged()).toEqual(['1.', '2.', '1.', '2.']);
  // Bob's new item after the last one names the restarted list.
  caret(bob, 3, 4);
  bob.surface!.splitParagraph();
  expect(converged()).toEqual(['1.', '2.', '1.', '2.', '3.']);
  // Alice's undo moves her items back; Bob's item keeps a list instance, so it keeps a number.
  alice.surface!.undo();
  const merged = converged();
  expect(merged.slice(0, 4)).toEqual(['1.', '2.', '3.', '4.']);
  expect(merged[4]).not.toBeNull();
});

test('a continue that advances the count converges while a peer adds an item', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  caret(alice, 2, 0);
  expect(alice.exec({ type: 'restartListNumbering' }).ok).toBe(true);
  expect(converged()).toEqual(['1.', '2.', '1.', '2.']);

  pause();
  // "Set numbering value": continue the first list, and advance item three to 7.
  caret(alice, 2, 0);
  expect(alice.exec({ type: 'continueListNumbering', startAt: 7 }).ok).toBe(true);
  caret(bob, 3, 4);
  bob.surface!.splitParagraph();
  resume();
  const merged = converged();
  expect(merged.slice(0, 4)).toEqual(['1.', '2.', '7.', '8.']);
  expect(merged[4]).not.toBeNull();

  alice.surface!.undo();
  expect(converged().slice(0, 4)).toEqual(['1.', '2.', '1.', '2.']);
  alice.surface!.redo();
  expect(converged()).toEqual(merged);
});

test('a restart that moves a hidden item converges while a peer adds an item', async () => {
  // The third item's paragraph mark and text are hidden: it draws no marker, but it counts.
  const hidden =
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' +
    '<w:rPr><w:vanish/></w:rPr></w:pPr><w:r><w:rPr><w:vanish/></w:rPr><w:t>h</w:t></w:r></w:p>';
  const { alice, bob, converged, pause, resume } = await pairedEditors(
    item('one') + item('two') + hidden + item('four')
  );
  expect(converged()).toEqual(['1.', '2.', '4.']);

  pause();
  caret(alice, 1, 0);
  expect(alice.exec({ type: 'restartListNumbering', startAt: 5 }).ok).toBe(true);
  caret(bob, 3, 4);
  bob.surface!.splitParagraph();
  resume();
  // Bob's new item names the first list, which counts on after the restarted one.
  const merged = converged();
  expect(merged).toEqual(['1.', '5.', '7.', '8.']);

  alice.surface!.undo();
  expect(converged()).toEqual(['1.', '2.', '4.', '5.']);
  alice.surface!.redo();
  expect(converged()).toEqual(merged);
});
