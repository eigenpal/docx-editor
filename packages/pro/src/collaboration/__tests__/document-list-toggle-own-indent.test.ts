/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A list button over paragraphs with their own `w:ind` (§17.3.1.12) rewrites that indent so
// the list level's `w:pPr` (§17.9.22) applies. The rewrite and the numbering replicate
// together: through concurrent toggles, an edit and a deletion of a toggled paragraph, undo
// and redo, and a cold reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('list-toggle-own-indent-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const own = (text: string, ind: string) =>
  `<w:p><w:pPr><w:ind ${ind}/><w:jc w:val="center"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

/** Four centered paragraphs; the first and third carry an indent at the margin. */
async function pairedEditors() {
  const peers = await harness.pair(
    zipDocument(
      own('alpha', 'w:left="0" w:firstLine="0"') +
        own('bravo', 'w:right="720"') +
        own('charlie', 'w:left="0" w:firstLine="0"') +
        own('delta', 'w:left="1440"')
    )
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
  /** The converged saved paragraphs, checked against the peer and a cold reopen. */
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
const indentOf = (xml: string): string => xml.match(/<w:ind\b[^>]*\/>/)?.[0] ?? '';
const listed = (xml: string): boolean => xml.includes('<w:numPr>');

test('two peers bulleting different paragraphs at once converge with the indents rewritten', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();

  pause();
  caret(alice, 0);
  expect(alice.surface!.toggleList('bullet')).toBe(true);
  caret(bob, 3);
  expect(bob.surface!.toggleList('ordered')).toBe(true);
  resume();
  const both = converged();
  expect(both.slice(0, 4).map(listed)).toEqual([true, false, false, true]);
  expect(indentOf(both[0]!)).toBe('');
  // A first line at 1440 keeps its place: the text one 360 hanging indent after it.
  expect(indentOf(both[3]!)).toBe('<w:ind w:left="1800"/>');

  alice.surface!.undo();
  const undone = converged();
  expect(listed(undone[0]!)).toBe(false);
  expect(indentOf(undone[0]!)).toBe('<w:ind w:firstLine="0" w:left="0"/>');
  alice.surface!.redo();
  expect(indentOf(converged()[0]!)).toBe('');
});

test('a toggle converges while the peer types in and then deletes that paragraph', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();

  pause();
  caret(alice, 2);
  expect(alice.surface!.toggleList('bullet')).toBe(true);
  caret(bob, 2, 0);
  bob.surface!.insertPlainText('x');
  resume();
  const typed = converged();
  expect(typed[2]).toContain('xcharlie');
  expect(listed(typed[2]!)).toBe(true);
  expect(indentOf(typed[2]!)).toBe('');

  pause();
  caret(alice, 0);
  expect(alice.surface!.toggleList('bullet')).toBe(true);
  const ids = bob.surface!.session.paragraphIds();
  bob.surface!.setSelection({
    anchor: { paragraphId: ids[1]!, offset: 2 },
    head: { paragraphId: ids[2]!, offset: 4 },
  });
  bob.surface!.deleteSelection();
  resume();
  const settled = converged();
  expect(listed(settled[0]!)).toBe(true);
  expect(indentOf(settled[0]!)).toBe('');
});

test('both peers bulleting the same paragraph converge on one rewrite', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();

  pause();
  caret(alice, 0);
  expect(alice.surface!.toggleList('bullet')).toBe(true);
  caret(bob, 0);
  expect(bob.surface!.toggleList('bullet')).toBe(true);
  resume();
  const settled = converged();
  expect(listed(settled[0]!)).toBe(true);
  expect(indentOf(settled[0]!)).toBe('');
  // The trailing-only indent of the next paragraph is not touched.
  expect(indentOf(settled[1]!)).toBe('<w:ind w:right="720"/>');
});
