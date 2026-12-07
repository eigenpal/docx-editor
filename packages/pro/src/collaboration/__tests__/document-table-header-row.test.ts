/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The "Repeat as header row" command writes `w:tblHeader` (CT_OnOff in CT_TrPr, ECMA-376 Part 1
// 17.4.49) on the leading rows. Two participants converge on it through edits, history, row
// deletion, and a late join.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-header-row-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const TOGGLE = { type: 'toggleHeaderRow' } as const;
const row = (text: string) =>
  `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;

test('header rows converge with concurrent edits, history, deletion, and a late join', async () => {
  const peers = await harness.pair(
    zipDocument(
      '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
        row('Head') +
        row('Sub') +
        row('Body') +
        '</w:tbl><w:p/>'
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
  const headers = (editor: Editor) =>
    (
      serializeOoxmlPart(editor.surface!.session.part()).match(/<w:tr\b[\s\S]*?<\/w:tr>/g) ?? []
    ).map((tr) => tr.includes('w:tblHeader'));
  const select = (editor: Editor, text: string) => {
    const paragraphId = editor
      .surface!.session.paragraphIds()
      .find((id) => paragraphTextOf(editor.surface!.session.part(), id) === text);
    if (!paragraphId) throw Error('Missing paragraph');
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 1 },
      head: { paragraphId, offset: 1 },
    });
  };

  // Alice marks the first row while Bob types in it.
  select(alice, 'Head');
  select(bob, 'Head');
  peers.pause();
  expect(alice.exec(TOGGLE).ok).toBe(true);
  bob.surface!.type('x');
  sync();
  peers.resume();
  converge();
  expect(headers(bob)).toEqual([true, false, false]);
  expect(alice.findMatches('Hxead')).toHaveLength(1);

  // History reaches the other participant.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(headers(bob)).toEqual([false, false, false]);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(headers(bob)).toEqual([true, false, false]);

  // Bob extends the header run; the other participant sees the checked state.
  select(bob, 'Sub');
  expect(bob.exec(TOGGLE).ok).toBe(true);
  converge();
  select(alice, 'Sub');
  expect(alice.isActive(TOGGLE)).toBe(true);
  expect(headers(alice)).toEqual([true, true, false]);

  // Alice deletes the second header row while Bob types in it.
  peers.pause();
  select(alice, 'Sub');
  select(bob, 'Sub');
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  bob.surface!.type('y');
  sync();
  peers.resume();
  converge();
  expect(headers(bob)).toEqual([true, false]);

  const late = await harness.join(peers.alice, 'late');
  expect(saveReopenDigest(late.store.currentPackage())).toEqual(
    saveReopenDigest(alice.surface!.session.currentPackage())
  );
});
