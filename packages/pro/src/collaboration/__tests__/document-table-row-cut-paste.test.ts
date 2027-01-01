/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Cut and paste of whole table rows over a collaboration session (#2539, #2540). A cut of whole
// rows (`tr`, ECMA-376 Part 1, 17.4.78) removes them from the table (`tbl`, 17.4.37), and copied
// rows pasted at a caret in a cell (`tc`, 17.4.65) go above the caret's row. Both reach the
// peer as ordinary tree changes, so the room converges through concurrent typing, undo and redo,
// a reconnect, and save and reopen.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { selectCellRectangle } from '../../../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { paragraphTextFromLayout } from '../../../../core/src/layout/semantic-interaction.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-row-cut-paste', { offlineEditing: true });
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
const cell = (text: string, fill: string) =>
  `<w:tc><w:tcPr><w:shd w:val="clear" w:color="auto" w:fill="${fill}"/></w:tcPr>${p(text)}</w:tc>`;
const row = (name: string, fill: string) =>
  `<w:tr>${cell(`${name}1`, fill)}${cell(`${name}2`, fill)}</w:tr>`;
const BODY =
  p('Before') +
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `${row('A', 'FF0000')}${row('B', '00FF00')}${row('C', '0000FF')}</w:tbl>` +
  p('After');

const text = (editor: Editor) => editor.surface!.session.bodyText();
/** The cell fills in the saved main part, in document order. */
const fills = async (editor: Editor) =>
  [
    ...strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!).matchAll(
      /w:fill="([0-9A-F]{6})"/g
    ),
  ].map((match) => match[1]);

async function peers(body = BODY) {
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

async function reopenMatches(editor: Editor) {
  const reopened = mount({ document: new Uint8Array(await editor.save()) });
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(editor.surface!.session.currentPackage())
  );
}

function caretIn(editor: Editor, text: string, offset = 0) {
  const surface = editor.surface!;
  const id = surface.session
    .paragraphIds()
    .find((paragraphId) => paragraphTextFromLayout(surface.layout(), paragraphId) === text);
  if (!id) throw new Error(`no paragraph ${text}`);
  surface.setSelection({ anchor: { paragraphId: id, offset }, head: { paragraphId: id, offset } });
}

/** Copy row `index` of the table. */
function copyRow(editor: Editor, index: number) {
  selectCellRectangle(editor.surface!, { row: index, column: 0 }, { row: index, column: 1 });
  return editor.surface!.copyFlavours();
}

const ORIGINAL = 'Before\nA1\nA2\nB1\nB2\nC1\nC2\nAfter';

const wrapped = (value: string, fill: string) =>
  `<w:customXml w:element="Gate">${cell(value, fill)}</w:customXml>`;
const WRAPPED = BODY.replace(cell('A1', 'FF0000'), wrapped('A1', 'FF0000')).replace(
  cell('B2', '00FF00'),
  wrapped('B2', '00FF00')
);

test('cutting and pasting one column preserves concurrent typing in the other XML cell', async () => {
  const { pair, alice, bob, flush, converge } = await peers(WRAPPED);
  const column = () =>
    selectCellRectangle(alice.surface!, { row: 0, column: 1 }, { row: 1, column: 1 });
  pair.pause();
  column();
  const copied = alice.surface!.copyFlavours();
  expect(copied.text).toBe('A2\nB2');
  expect(alice.exec({ type: 'cut' }).ok).toBe(true);
  caretIn(bob, 'A1', 2);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(bob)).toBe('Before\nA1!\n\nB1\n\nC1\nC2\nAfter');
  column();
  expect(alice.surface!.pasteRich(copied.text, copied.html)).toBe(true);
  converge();
  expect(text(bob)).toBe(ORIGINAL.replace('A1', 'A1!'));
  await reopenMatches(alice);
  await reopenMatches(bob);
});

test('pasting a complete row between XML cells keeps both columns after reconnect', async () => {
  const { pair, alice, bob, converge } = await peers(WRAPPED);
  pair.pause();
  selectCellRectangle(
    alice.surface!,
    { row: 0, column: 0 },
    { row: 0, column: 1 },
    { asRows: true }
  );
  const copied = alice.surface!.copyFlavours();
  expect(alice.exec({ type: 'cut' }).ok).toBe(true);
  caretIn(alice, 'B2');
  expect(alice.surface!.pasteRich(copied.text, copied.html)).toBe(true);
  pair.resume();
  converge();
  expect(text(bob)).toBe(ORIGINAL);
  expect(await fills(bob)).toEqual(['FF0000', 'FF0000', '00FF00', '00FF00', '0000FF', '0000FF']);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('Before\nB1\nB2\nC1\nC2\nAfter');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(text(alice)).toBe(ORIGINAL);
  await reopenMatches(alice);
  await reopenMatches(bob);
});

test('a cut of a whole row reaches the other peer, and undo and redo replay', async () => {
  const { alice, bob, converge } = await peers();
  copyRow(alice, 1);
  expect(alice.exec({ type: 'cut' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('Before\nA1\nA2\nC1\nC2\nAfter');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe(ORIGINAL);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('Before\nA1\nA2\nC1\nC2\nAfter');
  await reopenMatches(bob);
});

test('a cut of a row while the other peer types in it converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  copyRow(alice, 1);
  expect(alice.exec({ type: 'cut' }).ok).toBe(true);
  caretIn(bob, 'B1', 2);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(alice).startsWith('Before\nA1\nA2\n')).toBe(true);
  expect(text(alice).endsWith('C1\nC2\nAfter')).toBe(true);
  await reopenMatches(alice);
});

test('rows pasted at a caret reach the other peer with their fills, and undo replays', async () => {
  const { alice, bob, converge } = await peers();
  const copied = copyRow(alice, 0);
  caretIn(alice, 'C2', 1);
  expect(alice.surface!.pasteRich(copied.text, copied.html)).toBe(true);
  converge();
  expect(text(bob)).toBe('Before\nA1\nA2\nB1\nB2\nA1\nA2\nC1\nC2\nAfter');
  const pasted = ['FF0000', 'FF0000', '00FF00', '00FF00', 'FF0000', 'FF0000', '0000FF', '0000FF'];
  expect(await fills(bob)).toEqual(pasted);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe(ORIGINAL);
  await reopenMatches(bob);
});

test('a paste at a caret while the other peer types in the caret row keeps both edits', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  const copied = copyRow(alice, 0);
  pair.pause();
  caretIn(alice, 'C1');
  expect(alice.surface!.pasteRich(copied.text, copied.html)).toBe(true);
  caretIn(bob, 'C1', 2);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(alice)).toBe('Before\nA1\nA2\nB1\nB2\nA1\nA2\nC1!\nC2\nAfter');
  await reopenMatches(alice);
});

test('cut and paste made offline move the row on the other peer after a reconnect', async () => {
  const { pair, alice, bob, converge } = await peers();
  pair.pause();
  const copied = copyRow(bob, 2);
  expect(bob.exec({ type: 'cut' }).ok).toBe(true);
  caretIn(bob, 'A1');
  expect(bob.surface!.pasteRich(copied.text, copied.html)).toBe(true);
  pair.resume();
  converge();
  expect(text(alice)).toBe('Before\nC1\nC2\nA1\nA2\nB1\nB2\nAfter');
  await reopenMatches(alice);
});

test('a paste at a caret while the other peer cuts the caret row converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  const copied = copyRow(alice, 0);
  pair.pause();
  caretIn(alice, 'C1');
  expect(alice.surface!.pasteRich(copied.text, copied.html)).toBe(true);
  copyRow(bob, 2);
  expect(bob.exec({ type: 'cut' }).ok).toBe(true);
  flush();
  pair.resume();
  converge();
  expect(text(alice).startsWith('Before\nA1\nA2\nB1\nB2\n')).toBe(true);
  expect(text(alice)).not.toContain('C1');
  await reopenMatches(alice);
});
