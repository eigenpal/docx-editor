/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Shift+End on the last line of a paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22) selects
// its mark. Peers see that selection, and an edit over it converges with a concurrent edit.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('line-end-selection-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const mounted: { editor: Editor; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of mounted.splice(0)) {
    editor.destroy();
    container.remove();
  }
  harness.cleanup();
});

const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

test('a line-end selection through a paragraph mark replicates and converges', async () => {
  const peers = await harness.pair(
    zipDocument(paragraph('red green') + paragraph('blue') + paragraph('tail') + '<w:sectPr/>')
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    mounted.push({ editor, container });
    return editor;
  }) as [Editor, Editor];
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const converged = () => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  };
  const at = (editor: Editor, index: number, offset: number) => {
    const paragraphId = editor.surface!.session.paragraphIds()[index]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset },
    });
  };

  at(alice, 0, 4);
  alice.surface!.navigate('lineEnd', true);
  expect(alice.surface!.selectedText()).toBe('green\n');
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const ids = bob.surface!.session.paragraphIds();
  expect(peers.bob.room.session.remoteSelections()[0]).toMatchObject({
    anchor: { nodeId: ids[0], offset: 4 },
    head: { nodeId: ids[1], offset: 0 },
  });

  // Bob types into the paragraph that follows the selected mark while Alice replaces it.
  at(bob, 1, 4);
  peers.pause();
  alice.surface!.type('X');
  bob.surface!.type('!');
  sync();
  peers.resume();
  converged();
  expect(alice.surface!.session.bodyText()).toBe('red Xblue!\ntail');

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(alice.surface!.session.bodyText()).toBe('red green\nblue!\ntail');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  expect(bob.surface!.session.bodyText()).toBe('red Xblue!\ntail');

  // A peer deletes the paragraph after the mark while the selection waits offline.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  at(alice, 0, 4);
  alice.surface!.navigate('lineEnd', true);
  peers.pause();
  at(bob, 1, 0);
  bob.surface!.navigate('lineEnd', true);
  bob.surface!.deleteBackward();
  sync();
  peers.resume();
  converged();
  expect(alice.surface!.session.bodyText()).toBe('red green\ntail');
  alice.surface!.layout();
  const survivingIds = alice.surface!.session.paragraphIds();
  const { anchor, head } = alice.surface!.state().selection;
  expect(survivingIds).toContain(anchor.paragraphId);
  expect(survivingIds).toContain(head.paragraphId);
  const late = await harness.join(peers.alice, 'late-peer');
  expect(saveReopenDigest(late.store.currentPackage())).toEqual(
    saveReopenDigest(alice.surface!.session.currentPackage())
  );
});
