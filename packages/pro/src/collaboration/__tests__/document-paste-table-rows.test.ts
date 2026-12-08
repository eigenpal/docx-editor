/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A table pasted over whole selected rows lands as rows above them (`tbl`, ECMA-376 Part 1
// §17.4.37; `tr`, §17.4.78), over a collaboration session. The paste reaches the peer as
// ordinary tree changes, so the room converges through concurrent typing, undo and redo, a
// reconnect, and save and reopen. A table that cannot join (another `tblStyle`, §17.4.62) splits
// the selected table, and the split converges too.

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { selectCellRectangle } from '../../../../core/src/editor/__tests__/paginated-surface-fixtures.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('paste-table-rows', { offlineEditing: true });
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

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;
const body = (tblPr = '') =>
  p('Before') +
  `<w:tbl>${tblPr}<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>` +
  `<w:tr>${cell('A1')}${cell('A2')}</w:tr><w:tr>${cell('B1')}${cell('B2')}</w:tr></w:tbl>` +
  p('After');
const PASTED =
  '<html><body><table border="1"><tr><td>ha</td><td>hb</td></tr>' +
  '<tr><td>hc</td><td>hd</td></tr></table></body></html>';

const text = (editor: Editor) => editor.surface!.session.bodyText();
const tables = (editor: Editor) => {
  const root = editor.surface!.session.part().root.children[0];
  if (!root || root.kind === 'textValue') return 0;
  return root.children.filter((child) => child.kind === 'table').length;
};

async function peers(source = body()) {
  const pair = await harness.pair(zipDocument(source));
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

async function reopenMatches(editor: Editor) {
  const reopened = mount({ document: new Uint8Array(await editor.save()) });
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(editor.surface!.session.currentPackage())
  );
}

function pasteOverSecondRow(editor: Editor) {
  // Selected as a row, as the row grip and Select row do.
  selectCellRectangle(
    editor.surface!,
    { row: 1, column: 0 },
    { row: 1, column: 1 },
    { asRows: true }
  );
  editor.surface!.pasteRich('ha\thb\nhc\thd', PASTED);
}

const MERGED = 'Before\nA1\nA2\nha\nhb\nhc\nhd\nB1\nB2\nAfter';

test('the pasted rows reach the other peer, and undo and redo replay', async () => {
  const { alice, bob, converge } = await peers();
  pasteOverSecondRow(alice);
  converge();
  expect(text(bob)).toBe(MERGED);
  expect(tables(bob)).toBe(1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('Before\nA1\nA2\nB1\nB2\nAfter');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe(MERGED);
  await reopenMatches(bob);
});

test('the paste while the other peer types in the selected row keeps both edits', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  pasteOverSecondRow(alice);
  const ids = bob.surface!.session.paragraphIds();
  bob.surface!.setSelection({
    anchor: { paragraphId: ids[3]!, offset: 2 },
    head: { paragraphId: ids[3]!, offset: 2 },
  });
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(alice)).toBe(MERGED.replace('B1', 'B1!'));
  await reopenMatches(alice);
});

test('the paste while the other peer deletes the selected row converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  pasteOverSecondRow(alice);
  selectCellRectangle(bob.surface!, { row: 1, column: 0 }, { row: 1, column: 1 });
  expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
  flush();
  pair.resume();
  converge();
  expect(text(alice).startsWith('Before\nA1\nA2\n')).toBe(true);
  expect(text(alice).endsWith('\nAfter')).toBe(true);
  await reopenMatches(alice);
});

test('a paste made offline reaches the other peer after a reconnect', async () => {
  const { pair, alice, bob, converge } = await peers();
  pair.pause();
  pasteOverSecondRow(bob);
  pair.resume();
  converge();
  expect(text(alice)).toBe(MERGED);
  await reopenMatches(alice);
});

test('a split for a table with another style reaches the other peer and undoes', async () => {
  const { alice, bob, converge } = await peers(
    body('<w:tblPr><w:tblStyle w:val="Grid"/></w:tblPr>')
  );
  pasteOverSecondRow(alice);
  converge();
  expect(text(bob)).toBe(MERGED);
  expect(tables(bob)).toBe(3);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(tables(bob)).toBe(1);
  await reopenMatches(bob);
});

// A visually right-to-left table (`bidiVisual`, `CT_OnOff`, 17.4.1): the pasted rows take its
// direction and join it, because that property has no row exception form (17.4.60).
test('rows pasted into a right-to-left table join it, and the join converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers(
    body('<w:tblPr><w:bidiVisual/></w:tblPr>')
  );
  pair.pause();
  pasteOverSecondRow(alice);
  const ids = bob.surface!.session.paragraphIds();
  bob.surface!.setSelection({
    anchor: { paragraphId: ids[3]!, offset: 2 },
    head: { paragraphId: ids[3]!, offset: 2 },
  });
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(bob)).toBe(MERGED.replace('B1', 'B1!'));
  expect(tables(bob)).toBe(1);
  const saved = strFromU8(unzipSync(new Uint8Array(await bob.save()))['word/document.xml']!);
  expect(saved).toContain('<w:bidiVisual/>');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('Before\nA1\nA2\nB1!\nB2\nAfter');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(tables(bob)).toBe(1);
  await reopenMatches(bob);
});
