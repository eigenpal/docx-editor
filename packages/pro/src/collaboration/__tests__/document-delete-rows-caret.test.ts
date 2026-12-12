/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Delete rows (`w:tr`, ECMA-376 Part 1, 17.4.78) puts the caret in the row that takes the
// deleted rows' place. Two participants converge through the deletion, a concurrent edit in
// that row, undo, and redo.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('delete-rows-caret-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (a: string, b: string) => `<w:tr><w:tc>${p(a)}</w:tc><w:tc>${p(b)}</w:tc></w:tr>`;

test('Delete rows moves the caret into the next row and converges', async () => {
  const peers = await harness.pair(
    zipDocument(
      '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
        row('A', 'B') +
        row('C', 'D') +
        row('E', 'F') +
        `</w:tbl>${p('after')}`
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
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    sync();
    const a = alice.surface!.session.currentPackage();
    const b = bob.surface!.session.currentPackage();
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
  };
  const textAt = (editor: Editor) =>
    paragraphTextOf(
      editor.surface!.session.part(),
      editor.surface!.state().selection.head.paragraphId
    );
  const select = (editor: Editor, text: string) => {
    const paragraphId = editor
      .surface!.session.paragraphIds()
      .find((id) => paragraphTextOf(editor.surface!.session.part(), id) === text);
    if (!paragraphId) throw Error(`Missing paragraph ${text}`);
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 1 },
      head: { paragraphId, offset: 1 },
    });
  };

  select(alice, 'D');
  select(bob, 'F');
  peers.pause();
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  expect(textAt(alice)).toBe('F');
  bob.surface!.type('x');
  sync();
  peers.resume();
  converge();
  expect(alice.findMatches('Fx')).toHaveLength(1);
  expect(alice.findMatches('C')).toHaveLength(0);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.findMatches('C')).toHaveLength(1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(bob.findMatches('C')).toHaveLength(0);
});
