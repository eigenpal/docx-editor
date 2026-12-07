/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The cells of a row (`tc`, ECMA-376 Part 1 §17.4.65), copied by a drag and pasted over another
// row selected by a drag, replace that row's cells, and each cell keeps its fill (`shd`,
// §17.4.32, in `tcPr`, §17.4.69). Rows copied as rows (`tr`, §17.4.78) and pasted over a row
// selected as a row go above it. Over a collaboration session, both reach the peer as ordinary
// tree changes and converge through concurrent typing, a concurrent row deletion, undo and redo,
// a reconnect, and save and reopen. How the selection was made stays local: it never reaches
// the peer or the document.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { selectCellRectangle } from '../../../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { serializeOoxmlPart } from '../../../../core/src/store/package/ooxml-serialize.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('paste-cells-over-rows', { offlineEditing: true });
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

const FILLS = ['FFC7CE', 'C6EFCE'];
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (text: string, fill: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>` +
  `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/></w:tcPr>${p(text)}</w:tc>`;
const row = (name: string) =>
  `<w:tr>${cell(`${name}1`, FILLS[0]!)}${cell(`${name}2`, FILLS[1]!)}</w:tr>`;
const BODY =
  p('Before') +
  '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `${row('A')}${row('B')}${row('C')}</w:tbl>` +
  p('After');
const ORIGINAL = 'Before\nA1\nA2\nB1\nB2\nC1\nC2\nAfter';
const REPLACED = 'Before\nA1\nA2\nA1\nA2\nC1\nC2\nAfter';

const text = (editor: Editor) => editor.surface!.session.bodyText();
const serialized = (editor: Editor) => serializeOoxmlPart(editor.surface!.session.part());
/** The fill of each cell of the table, row by row. */
const fills = (editor: Editor) =>
  [...serialized(editor).matchAll(/<w:tr[ >].*?<\/w:tr>/gs)].map((tr) =>
    [...tr[0].matchAll(/w:fill="([0-9A-F]+)"/g)].map((match) => match[1])
  );

async function peers() {
  const pair = await harness.pair(zipDocument(BODY));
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

function selectRow(editor: Editor, index: number, asRows = false) {
  selectCellRectangle(
    editor.surface!,
    { row: index, column: 0 },
    { row: index, column: 1 },
    { asRows }
  );
}

/** Copy the first row, then paste it over the second, each selected by a drag or as a row. */
function copyFirstOverSecond(editor: Editor, asRows = false) {
  selectRow(editor, 0, asRows);
  const copied = editor.surface!.copyFlavours();
  selectRow(editor, 1, asRows);
  expect(editor.surface!.pasteRich(copied.text, copied.html)).toBe(true);
}

test('cells pasted over a dragged row replace its cells on both peers, and undo and redo replay', async () => {
  const { alice, bob, converge } = await peers();
  copyFirstOverSecond(alice);
  converge();
  expect(text(bob)).toBe(REPLACED);
  // The replaced row keeps its own fills, and no row is added.
  expect(fills(bob)).toEqual([FILLS, FILLS, FILLS]);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe(ORIGINAL);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe(REPLACED);
  await reopenMatches(bob);
});

test('rows copied as rows, pasted over a row selected as a row, go above it on both peers', async () => {
  const { alice, bob, converge } = await peers();
  copyFirstOverSecond(alice, true);
  converge();
  expect(text(bob)).toBe('Before\nA1\nA2\nA1\nA2\nB1\nB2\nC1\nC2\nAfter');
  await reopenMatches(bob);
});

test('the paste while the other peer types in a target cell converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  copyFirstOverSecond(alice);
  const ids = bob.surface!.session.paragraphIds();
  // B1, the first cell of the second row.
  bob.surface!.setSelection({
    anchor: { paragraphId: ids[3]!, offset: 2 },
    head: { paragraphId: ids[3]!, offset: 2 },
  });
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(alice).startsWith('Before\nA1\nA2\n')).toBe(true);
  expect(text(alice).endsWith('C1\nC2\nAfter')).toBe(true);
  await reopenMatches(alice);
});

test('the paste while the other peer deletes the target row converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  copyFirstOverSecond(alice);
  selectRow(bob, 1);
  expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
  flush();
  pair.resume();
  converge();
  expect(text(alice).startsWith('Before\nA1\nA2\n')).toBe(true);
  expect(text(alice).endsWith('C1\nC2\nAfter')).toBe(true);
  await reopenMatches(alice);
});

test('a paste made offline reaches the other peer after a reconnect', async () => {
  const { pair, alice, bob, converge } = await peers();
  pair.pause();
  copyFirstOverSecond(bob);
  pair.resume();
  converge();
  expect(text(alice)).toBe(REPLACED);
  await reopenMatches(alice);
});

test("a row selection stays one across the other peer's row deletion, and stays local", async () => {
  const { alice, bob, converge } = await peers();
  selectRow(bob, 0, true);
  const copied = bob.surface!.copyFlavours();
  selectRow(bob, 2, true);
  // Alice deletes the second row; Bob's selection moves up and is still a row selection.
  selectRow(alice, 1);
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  converge();
  expect(bob.surface!.state().cellSelection?.selectedAsRows).toBe(true);
  expect(bob.surface!.pasteRich(copied.text, copied.html)).toBe(true);
  converge();
  expect(text(alice)).toBe('Before\nA1\nA2\nA1\nA2\nC1\nC2\nAfter');
  // The way Bob selected never reaches the document.
  expect(serialized(alice)).not.toContain('selectedAsRows');
  await reopenMatches(alice);
});
