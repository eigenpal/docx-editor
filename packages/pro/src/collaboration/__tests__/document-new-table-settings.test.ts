/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, type Peer } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { tableTemplate } from '../../../../core/src/editor/__tests__/new-table-fixture.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('new-table-settings', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

function attach(peer: Peer): Editor {
  peer.detach();
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: peer.room.document,
    fonts: [],
    modules: [collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  return editor;
}

function select(editor: Editor, index: number, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

async function saved(editor: Editor) {
  const bytes = await editor.save();
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: bytes,
    fonts: [],
  });
  try {
    expect(reopened.surface!.session.bodyText()).toBe(editor.surface!.session.bodyText());
  } finally {
    reopened.destroy();
  }
  return strFromU8(unzipSync(new Uint8Array(bytes))['word/document.xml']!);
}

test('peers share the caption and table, including an undo, a reconnect and a concurrent edit', async () => {
  const peers = await harness.pair(tableTemplate());
  const alice = attach(peers.alice);
  const bob = attach(peers.bob);
  const compare = async () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
    const xml = await saved(alice);
    expect(await saved(bob)).toBe(xml);
    return xml;
  };
  peers.pause();
  select(alice, 1, 0);
  expect(alice.exec({ type: 'insertTable', rows: 1, cols: 1 }).ok).toBe(true);
  select(bob, 0, 6);
  expect(bob.exec({ type: 'insertText', text: 's' }).ok).toBe(true);
  peers.resume();
  const inserted = await compare();
  expect(inserted).toContain('>Surveys<');
  expect(inserted).toContain('w:tblStyle w:val="Ocean"');
  expect(inserted.match(/SEQ Table/g)).toHaveLength(1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  const undone = await compare();
  expect(undone).not.toContain('SEQ Table');
  expect(undone).not.toContain('<w:tbl>');
  expect(undone).toContain('>Surveys<');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(await compare()).toBe(inserted);
  expect(alice.exec({ type: 'insertText', text: 'River' }).ok).toBe(true);
  expect((await compare()).split('</w:tc>')[0]).toContain('>River<');
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  expect(peers.bob.room.session.remoteSelections()[0]?.head).toMatchObject({
    nodeId: bob.findMatches('River')[0]!.blockId,
    offset: 5,
  });
  peers.pause();
  select(bob, 2, 0, 5);
  expect(bob.exec({ type: 'insertText', text: 'Chart' }).ok).toBe(true);
  expect(alice.exec({ type: 'deleteTable' }).ok).toBe(true);
  peers.resume();
  const deleted = await compare();
  expect(deleted).not.toContain('<w:tbl>');
  expect(deleted).toContain('Chart');
  expect(deleted.match(/SEQ Table/g)).toHaveLength(1);
  const joining = attach(await harness.join(peers.alice, 'joining'));
  expect(await saved(joining)).toBe(deleted);
});
