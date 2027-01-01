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
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { guideParagraph } from '../../../../core/src/layout/__tests__/ruby-fixture.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('phonetic-guides', { offlineEditing: true });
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
  const paragraphId = surface.session.paragraphIds()[0]!;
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
      // Resolve the remote layout before checking its painted DOM.
      surface.layout();
      expect(surface.session.bodyText()).toBe(text);
      const hasGuide = text.includes('\ufffc');
      expect(container.querySelector('ruby rt')?.textContent).toBe(hasGuide ? 'WIL-oh' : undefined);
      const bytes = await editor.save();
      const saved = strFromU8(unzipSync(new Uint8Array(bytes))['word/document.xml']!);
      expect(saved.includes('<w:ruby>')).toBe(hasGuide);
      const reopened = createDocxEditor({
        document: bytes,
        fonts: [],
        container: document.createElement('div'),
      });
      try {
        expect(reopened.surface!.session.bodyText()).toBe(text);
        reopened.surface!.selectAll();
        expect(reopened.surface!.selectedText()).toBe(text.replace('\ufffc', 'willow'));
      } finally {
        reopened.destroy();
      }
      return saved;
    },
  };
}

async function pair() {
  const peers = await harness.pair(zipDocument(guideParagraph()));
  const alice = open(peers.alice);
  const bob = open(peers.bob);
  return {
    peers,
    alice,
    bob,
    async verify(text: string) {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
      const saved = await alice.verify(text);
      expect(await bob.verify(text)).toBe(saved);
      return saved;
    },
  };
}

test('map one remote selection and concurrent edits around both levels, including after reconnect', async () => {
  const { peers, alice, bob, verify } = await pair();
  await verify('ab\ufffccd');
  alice.select(2, 3);
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const remote = peers.bob.room.session.remoteSelections()[0]!;
  expect(remote.anchor).toMatchObject({ nodeId: bob.paragraphId, offset: 2 });
  expect(remote.head).toMatchObject({ nodeId: bob.paragraphId, offset: 3 });
  peers.pause();
  alice.select(2);
  alice.surface.type('X');
  bob.select(3);
  bob.surface.type('Y');
  peers.resume();
  const saved = await verify('abX\ufffcYcd');
  const joining = open(await harness.join(peers.alice, 'joining'));
  expect(await joining.verify('abX\ufffcYcd')).toBe(saved);
});

test('restore only the guide on undo after a concurrent edit', async () => {
  const { peers, alice, bob, verify } = await pair();
  peers.pause();
  alice.select(2, 3);
  alice.surface.deleteForward();
  bob.select(4);
  bob.surface.type('Y');
  peers.resume();
  await verify('abcYd');
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  await verify('ab\ufffccYd');
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  await verify('abcYd');
});
