/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Deleting a row beside a cell that starts with a block-level content control converges with a
// peer who types in that control, undoes everywhere, and survives save and reopen (#2414).
//
// `tc`, ECMA-376 Part 1 §17.4.65; `sdt` (Block-Level Structured Document Tag), §17.5.2.29.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { contentControlsIn } from '@docx-editor.dev/core/store';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-delete-cell-control', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function mount(options: Parameters<typeof createDocxEditor>[0]) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return editor;
}

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const tc = (blocks: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${blocks}</w:tc>`;
const TABLE =
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${tc(`<w:sdt><w:sdtPr/><w:sdtContent>${p('Inside')}</w:sdtContent></w:sdt>`)}${tc(p('B1'))}</w:tr>` +
  `<w:tr>${tc(p('A2'))}${tc(p('B2'))}</w:tr></w:tbl>` +
  p('After');

async function peers(body: string) {
  const pair = await harness.pair(zipDocument(body));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Editor, Editor];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
  };
  return { pair, alice, bob, flush, converge };
}

function caretAt(editor: Editor, index: number, offset: number) {
  const id = editor.surface!.session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset },
    head: { paragraphId: id, offset },
  });
}

test('a row deleted beside a control converges with a peer typing in the control', async () => {
  const { pair, alice, bob, flush, converge } = await peers(TABLE);
  pair.pause();
  caretAt(alice, 2, 1);
  expect(alice.exec({ type: 'deleteRow' })).toEqual({ ok: true, changed: true });
  caretAt(bob, 0, 6);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(bob.surface!.session.bodyText()).toBe('Inside!\nB1\nAfter');
  expect(contentControlsIn(mainPart(bob.surface!.session.currentPackage()).root)).toHaveLength(1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.surface!.session.bodyText()).toBe('Inside!\nB1\nA2\nB2\nAfter');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  const reopened = mount({ document: new Uint8Array(await bob.save()) });
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.surface!.session.currentPackage())
  );
});
