/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The list button that turns a list off removes `w:numPr` (§17.3.1.19) and the List Paragraph
// `w:pStyle` (§17.3.1.27) that the list button added, so the style's `w:ind` (§17.3.1.12) goes
// too. Both writes replicate together: through a peer that types in or deletes the paragraph,
// undo and redo, and a cold reopen (#2609).
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { blankDocumentBytes, createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('list-toggle-off-style-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

async function pairedEditors() {
  const peers = await harness.pair(blankDocumentBytes());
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
    const saved = alice.surface!.session.save();
    const cold = createDocxEditor({ container: document.createElement('div'), document: saved });
    try {
      expect(saveReopenDigest(cold.surface!.session.currentPackage())).toEqual(
        saveReopenDigest(left)
      );
    } finally {
      cold.destroy();
    }
    const xml = strFromU8(unzipSync(saved)['word/document.xml']!);
    return xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? [];
  };
  return { alice, bob, converged, pause: peers.pause, resume: peers.resume };
}

const caret = (editor: Editor, index: number, offset = 1) => {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
};
const styled = (xml: string): boolean => xml.includes('<w:pStyle w:val="ListParagraph"/>');
const listed = (xml: string): boolean => xml.includes('<w:numPr>');

/** Two paragraphs, both bulleted by Alice and replicated to Bob. */
async function bulleted() {
  const editors = await pairedEditors();
  const { alice, converged } = editors;
  caret(alice, 0, 0);
  alice.surface!.insertPlainText('alpha');
  alice.surface!.splitParagraph();
  alice.surface!.insertPlainText('bravo');
  const ids = alice.surface!.session.paragraphIds();
  alice.surface!.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[1]!, offset: 1 },
  });
  expect(alice.surface!.toggleList('bullet')).toBe(true);
  const on = converged();
  expect(on.map(styled)).toEqual([true, true]);
  return editors;
}

test('a list turned off while the peer types converges without the List Paragraph style', async () => {
  const { alice, bob, converged, pause, resume } = await bulleted();

  pause();
  caret(alice, 0);
  expect(alice.surface!.toggleList('bullet')).toBe(true);
  caret(bob, 0, 0);
  bob.surface!.insertPlainText('x');
  resume();
  const off = converged();
  expect(off[0]).toContain('xalpha');
  expect(styled(off[0]!)).toBe(false);
  expect(listed(off[0]!)).toBe(false);
  // The other item is not touched.
  expect(styled(off[1]!)).toBe(true);

  alice.surface!.undo();
  const undone = converged();
  expect(styled(undone[0]!)).toBe(true);
  expect(listed(undone[0]!)).toBe(true);
  alice.surface!.redo();
  const redone = converged();
  expect(styled(redone[0]!)).toBe(false);
  expect(listed(redone[0]!)).toBe(false);
});

test('a list turned off while the peer deletes that paragraph converges', async () => {
  const { alice, bob, converged, pause, resume } = await bulleted();

  pause();
  caret(alice, 1);
  expect(alice.surface!.toggleList('bullet')).toBe(true);
  const ids = bob.surface!.session.paragraphIds();
  bob.surface!.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 5 },
    head: { paragraphId: ids[1]!, offset: 5 },
  });
  bob.surface!.deleteSelection();
  resume();
  converged();
});
