/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A list button continues the list (`w:numId`, §17.9.18, in `w:numPr`, CT_NumPr, §17.3.1.19)
// of an earlier item on its own definition across plain paragraphs. The continued numbering
// replicates: through concurrent toggles, undo and redo, a peer deleting the earlier item, and
// a cold reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('list-toggle-continues-nearby-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

/** First, Note, Second, Note 2, Third; Alice has numbered First, and Bob has it. */
async function pairedEditors() {
  const peers = await harness.pair(
    zipDocument(p('First') + p('Note') + p('Second') + p('Note 2') + p('Third'))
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
  caret(alice, 0);
  expect(alice.surface!.toggleList('ordered')).toBe(true);
  converged();
  return { alice, bob, converged, pause: peers.pause, resume: peers.resume };
}

const caret = (editor: Editor, index: number, offset = 1) => {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
};
const numIdOf = (xml: string): string | null => /<w:numId w:val="(\d+)"\/>/.exec(xml)?.[1] ?? null;
/** The painted marker text per paragraph, in reading order. */
const markers = (editor: Editor): (string | null)[] =>
  editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? [fragment.marker?.text ?? null] : []));

test('two peers continuing the same list at once converge on one list', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();

  pause();
  caret(alice, 2);
  expect(alice.surface!.toggleList('ordered')).toBe(true);
  caret(bob, 4);
  expect(bob.surface!.toggleList('ordered')).toBe(true);
  resume();
  const both = converged();
  const first = numIdOf(both[0]!);
  expect(first).not.toBeNull();
  expect([numIdOf(both[2]!), numIdOf(both[4]!)]).toEqual([first, first]);
  for (const editor of [alice, bob]) {
    expect(markers(editor)).toEqual(['1.', null, '2.', null, '3.']);
  }

  alice.surface!.undo();
  const undone = converged();
  expect(numIdOf(undone[2]!)).toBeNull();
  expect(markers(bob)).toEqual(['1.', null, null, null, '2.']);
  alice.surface!.redo();
  expect(numIdOf(converged()[2]!)).toBe(first);
  expect(markers(bob)).toEqual(['1.', null, '2.', null, '3.']);
});

test('both peers continuing the same paragraph converge', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();

  pause();
  caret(alice, 2);
  expect(alice.surface!.toggleList('ordered')).toBe(true);
  caret(bob, 2);
  expect(bob.surface!.toggleList('ordered')).toBe(true);
  resume();
  const both = converged();
  expect(numIdOf(both[2]!)).toBe(numIdOf(both[0]!));
  expect(markers(alice)).toEqual(['1.', null, '2.', null, null]);
});

test('a toggle converges while the peer deletes the item it continues', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();

  pause();
  caret(alice, 2);
  expect(alice.surface!.toggleList('ordered')).toBe(true);
  const ids = bob.surface!.session.paragraphIds();
  bob.surface!.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[1]!, offset: 0 },
  });
  bob.surface!.deleteSelection();
  resume();
  const settled = converged();
  const second = settled.find((xml) => xml.includes('>Second<'))!;
  expect(numIdOf(second)).not.toBeNull();
  // The list definition outlives its first item, so Second still numbers.
  for (const editor of [alice, bob]) expect(markers(editor)).toContain('1.');
});
