/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// Row and column edits in a table that holds a locked content control converge between peers
// (#2413): a row insert away from the control applies while the other participant types, undo
// reaches every replica, a refused edit sends nothing, and the result survives save and reopen.
//
// `lock`, ECMA-376 Part 1 §17.5.2.23; `ST_Lock`, §17.18.49; `tr`, §17.4.78.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-structure-locks', { offlineEditing: true });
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
const LOCKED = `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${p('Locked')}</w:sdtContent></w:sdt>`;
const TABLE =
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${tc(p('A1'))}${tc(LOCKED)}</w:tr><w:tr>${tc(p('A2'))}${tc(p('B2'))}</w:tr></w:tbl>` +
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

function caretIn(editor: Editor, text: string, offset = 1) {
  const session = editor.surface!.session;
  const index = session.bodyText().split('\n').indexOf(text);
  const id = session.paragraphIds()[index]!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset },
    head: { paragraphId: id, offset },
  });
}

test('a row inserted away from a locked control converges with a peer typing', async () => {
  const { pair, alice, bob, flush, converge } = await peers(TABLE);
  pair.pause();
  caretIn(alice, 'A2');
  expect(alice.exec({ type: 'insertRow', where: 'below' })).toEqual({ ok: true, changed: true });
  caretIn(bob, 'B2', 2);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(bob.surface!.session.bodyText()).toBe('A1\nLocked\nA2\nB2!\n\n\nAfter');

  // The control's row refuses, and the refusal changes no replica.
  caretIn(alice, 'A1');
  expect(alice.exec({ type: 'deleteRow' })).toMatchObject({ ok: false, code: 'locked' });
  converge();

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.surface!.session.bodyText()).toBe('A1\nLocked\nA2\nB2!\nAfter');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  const reopened = mount({ document: new Uint8Array(await bob.save()) });
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.surface!.session.currentPackage())
  );
});

test('a column delete that takes a contentLocked control converges with a peer typing', async () => {
  const { pair, alice, bob, flush, converge } = await peers(TABLE);
  pair.pause();
  caretIn(alice, 'B2');
  expect(alice.exec({ type: 'deleteColumn' })).toEqual({ ok: true, changed: true });
  caretIn(bob, 'A2', 2);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(bob.surface!.session.bodyText()).toBe('A1\nA2!\nAfter');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.surface!.session.bodyText()).toBe('A1\nLocked\nA2!\nB2\nAfter');
});
