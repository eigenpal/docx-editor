/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A suggested deletion that empties a content control holding a control locked against removal
// (`w:lock` `sdtLocked`, ECMA-376 Part 1, 17.5.2.23), decided over a collaboration session: the
// decision keeps the locked control on both peers, and undo, redo and concurrent typing converge.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('tracked-locked-inner-control', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
// "ab" [2,13) "Outer Inner" "cd"; the inner control is locked against removal.
const BODY =
  `<w:p>${run('ab')}<w:sdt><w:sdtPr/><w:sdtContent>${run('Outer ')}` +
  `<w:sdt><w:sdtPr><w:lock w:val="sdtLocked"/></w:sdtPr><w:sdtContent>${run('Inner')}` +
  `</w:sdtContent></w:sdt></w:sdtContent></w:sdt>${run('cd')}</w:p><w:p>${run('other')}</w:p>`;

async function peers() {
  const pair = await harness.pair(zipDocument(BODY));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  alice.surface!.setAuthor('Alice');
  alice.surface!.setEditingMode('suggest');
  bob.surface!.setAuthor('Bob');
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(pair.alice.room.session.statusSnapshot().failureCount).toBe(0);
    expect(pair.bob.room.session.statusSnapshot().failureCount).toBe(0);
  };
  return { pair, alice, bob, flush, converge };
}

async function xml(editor: Editor): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

function strikeControl(editor: Editor) {
  const id = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: 2 },
    head: { paragraphId: id, offset: 13 },
  });
  editor.surface!.deleteBackward();
}

const LOCKED = /<w:sdt><w:sdtPr><w:lock w:val="sdtLocked"\/>/;

test('a peer accepting the deletion keeps the locked control on both peers', async () => {
  const { alice, bob, converge } = await peers();
  const before = await xml(bob);
  strikeControl(alice);
  converge();
  expect(await xml(bob)).toContain('<w:delText>Inner</w:delText>');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).toBe(before);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).toContain('<w:delText>Inner</w:delText>');
  expect(bob.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expect(saved).toMatch(LOCKED);
    expect(saved.match(/<w:sdt>/g)).toHaveLength(2);
    expect(saved).not.toContain('<w:del ');
  }
});

test('a direct deletion that empties the control keeps the locked control on both peers', async () => {
  const { alice, bob, converge } = await peers();
  alice.surface!.setEditingMode('edit');
  strikeControl(alice);
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expect(saved).toMatch(/<w:lock w:val="sdtLocked"\/><w:showingPlcHdr\/>/);
    expect(saved.match(/<w:sdt>/g)).toHaveLength(2);
  }
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(await xml(bob)).toContain('<w:t>Inner</w:t>');
});

test('a peer rejecting the deletion restores both controls', async () => {
  const { alice, bob, converge } = await peers();
  const before = await xml(bob);
  strikeControl(alice);
  converge();
  expect(bob.surface!.session.applyTreeOps([{ op: 'rejectAllRevisions' }]).committed).toBe(true);
  converge();
  expect(await xml(alice)).toBe(before);
});

test('typing in the locked control during the deletion converges and survives the decision', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  strikeControl(alice);
  const id = bob.surface!.session.paragraphIds()[0]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: id, offset: 10 },
    head: { paragraphId: id, offset: 10 },
  });
  bob.surface!.type('X');
  flush();
  pair.resume();
  converge();
  expect(alice.surface!.session.applyTreeOps([{ op: 'acceptAllRevisions' }]).committed).toBe(true);
  converge();
  for (const editor of [alice, bob]) {
    const saved = await xml(editor);
    expect(saved).toMatch(LOCKED);
    expect(saved).not.toContain('<w:del ');
  }
});
