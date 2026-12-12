/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Center (`w:jc`, §17.3.1.13) over a selection that reaches a generated table of contents
// (§17.16.5.68) skips the read-only rows. Each peer's toolbar reads the paragraphs the write
// changed, so both show Center pressed over Select All: after the press, through a concurrent
// edit by the peer, undo and redo, and a cold reopen.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('toc-paragraph-values-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const BODY =
  `<w:p>${run('Before')}</w:p>` +
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText>TOC \\o "1-1" \\h</w:instrText>' +
  `<w:fldChar w:fldCharType="separate"/></w:r>${run('Entry')}</w:p>` +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  `<w:p>${run('After')}</w:p>`;

async function pairedEditors() {
  const peers = await harness.pair(zipDocument(BODY));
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
  /** The converged main part, checked against the peer and a cold reopen. */
  const converged = (): string => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const cold = createDocxEditor({
      container: document.createElement('div'),
      document: alice.surface!.session.save(),
    });
    try {
      expect(saveReopenDigest(cold.surface!.session.currentPackage())).toEqual(
        saveReopenDigest(left)
      );
    } finally {
      cold.destroy();
    }
    return serializeOoxmlPart(bob.surface!.session.part());
  };
  return { alice, bob, converged, pause: peers.pause, resume: peers.resume };
}

const CENTER = { type: 'setAlignment', align: 'center' } as const;
const paragraphOf = (xml: string, text: string) =>
  (xml.match(/<w:p\b[\s\S]*?<\/w:p>/g) ?? []).find((p) => p.includes(`>${text}<`)) ?? '';
const centered = (xml: string, text: string) =>
  /<w:jc w:val="center"\/>/.test(paragraphOf(xml, text));
/** Whether the editor's toolbar reads Select All as centered. */
function readsCentered(editor: Editor): boolean {
  editor.surface!.selectAll();
  const formatting = editor.snapshot().formatting;
  return (
    formatting?.alignment === 'center' &&
    formatting.disagrees?.alignment === false &&
    editor.isActive(CENTER) === true
  );
}
/**
 * What both peers read once their layouts catch up. A remote change reaches layout through
 * the surface's scheduler, so the peer's toolbar follows a moment later.
 */
async function bothRead(alice: Editor, bob: Editor, expected: boolean): Promise<boolean[]> {
  const read = () => [readsCentered(alice), readsCentered(bob)];
  for (let tries = 0; tries < 100; tries += 1) {
    if (read().every((value) => value === expected)) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return read();
}

test('Center over a selection with a TOC reads centered on both peers', async () => {
  const { alice, bob, converged } = await pairedEditors();
  alice.surface!.selectAll();
  expect(alice.exec(CENTER)).toMatchObject({ ok: true, changed: true });
  let xml = converged();
  expect([centered(xml, 'Before'), centered(xml, 'Entry'), centered(xml, 'After')]).toEqual([
    true,
    false,
    true,
  ]);
  expect(await bothRead(alice, bob, true)).toEqual([true, true]);

  alice.surface!.undo();
  xml = converged();
  expect(centered(xml, 'Before')).toBe(false);
  expect(await bothRead(alice, bob, false)).toEqual([false, false]);
  alice.surface!.redo();
  converged();
  expect(await bothRead(alice, bob, true)).toEqual([true, true]);
});

test('a peer typing while the other centers over the TOC converges and reads centered', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  pause();
  alice.surface!.selectAll();
  expect(alice.exec(CENTER)).toMatchObject({ ok: true, changed: true });
  const ids = bob.surface!.session.paragraphIds();
  const last = ids[ids.length - 1]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: last, offset: 5 },
    head: { paragraphId: last, offset: 5 },
  });
  bob.surface!.insertPlainText('!');
  resume();
  const xml = converged();
  expect(xml).toContain('After!');
  expect(centered(xml, 'Entry')).toBe(false);
  expect(await bothRead(alice, bob, true)).toEqual([true, true]);
});

test('a peer removing the TOC while the other centers converges and reads centered', async () => {
  const { alice, bob, converged, pause, resume } = await pairedEditors();
  pause();
  alice.surface!.selectAll();
  expect(alice.exec(CENTER)).toMatchObject({ ok: true, changed: true });
  const ids = bob.surface!.session.paragraphIds();
  bob.surface!.setSelection({
    anchor: { paragraphId: ids[1]!, offset: 1 },
    head: { paragraphId: ids[1]!, offset: 1 },
  });
  expect(bob.exec({ type: 'removeToc' })).toMatchObject({ ok: true, changed: true });
  resume();
  const xml = converged();
  expect(xml).not.toContain('>Entry<');
  expect([centered(xml, 'Before'), centered(xml, 'After')]).toEqual([true, true]);
  expect(await bothRead(alice, bob, true)).toEqual([true, true]);
});
