/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { strFromU8, unzipSync } from 'fflate';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, type Peer } from './document-peer-support.ts';
import { directions } from '../../../../core/src/layout/__tests__/document-import-fixtures.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('document-imports', { offlineEditing: true });
const editors: ReturnType<typeof createDocxEditor>[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

function open(peer: Peer) {
  peer.detach();
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    fonts: [],
    document: peer.room.document,
    modules: [collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[1]!;
  return {
    surface,
    editor,
    paragraphId,
    select(from: number, to = from) {
      surface.setSelection({
        anchor: { paragraphId, offset: from },
        head: { paragraphId, offset: to },
      });
    },
    async verify(text: string) {
      surface.layout();
      expect(surface.session.bodyText()).toBe('Begin\n' + text);
      expect(container.querySelector('[data-docx-unsupported="altChunk"]')?.textContent).toBe(
        'Cross the bridge.'
      );
      expect(container.querySelector('[data-docx-unsupported="contentPart"]')?.textContent).toBe(
        '[XML]'
      );
      const bytes = await editor.save();
      const zip = unzipSync(new Uint8Array(bytes));
      const saved = strFromU8(zip['word/document.xml']!);
      expect(saved).toContain('<w:altChunk ');
      expect(saved).toContain('<w:contentPart ');
      expect(saved).not.toContain('Cross the bridge.');
      const stage = document.createElement('div');
      const reopened = createDocxEditor({ container: stage, fonts: [], document: bytes });
      try {
        expect(reopened.surface!.session.bodyText()).toBe('Begin\n' + text);
        expect(stage.textContent).toContain('Cross the bridge.');
        expect(stage.textContent).toContain('[XML]');
      } finally {
        reopened.destroy();
      }
      return saved;
    },
  };
}

test('remap remote selections and undo deletion beside a read-only import across peers', async () => {
  const peers = await harness.pair(directions());
  const alice = open(peers.alice);
  const bob = open(peers.bob);
  async function check(text: string) {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const saved = await alice.verify(text);
    expect(await bob.verify(text)).toBe(saved);
    return saved;
  }
  await check('Uphill');
  alice.select(3, 4);
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const remote = peers.bob.room.session.remoteSelections()[0]!;
  expect(remote.anchor).toMatchObject({ nodeId: bob.paragraphId, offset: 3 });
  expect(remote.head).toMatchObject({ nodeId: bob.paragraphId, offset: 4 });
  peers.pause();
  alice.surface.deleteForward();
  bob.select(5);
  bob.surface.type('Y');
  peers.resume();
  await check('UphlYl');
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  await check('UphilYl');
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  const saved = await check('UphlYl');
  const joining = open(await harness.join(peers.alice, 'joining'));
  expect(await joining.verify('UphlYl')).toBe(saved);
});

test('formatting before an inline XML reference keeps its position for both editors', async () => {
  const peers = await harness.pair(directions());
  const alice = open(peers.alice);
  const bob = open(peers.bob);
  const check = async (bold: boolean) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const saved = await alice.verify('Uphill');
    expect(await bob.verify('Uphill')).toBe(saved);
    expect(saved.includes('<w:b/>')).toBe(bold);
    expect(saved.replace(/<w:contentPart [^>]+\/>/g, '*').replace(/<[^>]+>/g, '')).toContain(
      'Up*hill'
    );
    return saved;
  };
  alice.select(0, 1);
  expect(alice.editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  await check(true);
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  await check(false);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  const saved = await check(true);
  const joining = open(await harness.join(peers.alice, 'joining'));
  expect(await joining.verify('Uphill')).toBe(saved);
});
