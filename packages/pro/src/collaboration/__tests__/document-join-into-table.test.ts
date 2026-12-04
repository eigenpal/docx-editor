/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Delete at the end of a paragraph that a table follows joins the paragraph into the table's
// first cell (`tbl`, ECMA-376 Part 1 §17.4.37; `tc`, §17.4.65), over a collaboration session.
// The join reaches the peer as ordinary tree changes, so the room converges through concurrent
// typing, undo and redo, a reconnect, and save and reopen. A paragraph between two tables of
// the same grid (`tblGrid`, §17.4.48) merges the tables; tables with other grids merge on one grid
// that keeps both tables' column edges (`gridSpan`, §17.4.17; `gridAfter`, §17.4.14).

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('join-into-table', { offlineEditing: true });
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

/** Selects paragraph `a` at `ao` to paragraph `b` at `bo`, by index in the body order. */
function select(editor: Editor, a: number, ao: number, b = a, bo = ao) {
  const ids = editor.surface!.session.paragraphIds();
  editor.surface!.setSelection({
    anchor: { paragraphId: ids[a]!, offset: ao },
    head: { paragraphId: ids[b]!, offset: bo },
  });
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (inner: string) => `<w:tc>${inner}</w:tc>`;
/** "S1a" | "S1end" with a section break | table [ "T1" | "T2" ] | "S2b". */
const BODY =
  p('S1a') +
  '<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>S1end</w:t></w:r></w:p>' +
  '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>' +
  cell(p('T1')) +
  cell(p('T2')) +
  '</w:tr></w:tbl>' +
  p('S2b');

const text = (editor: Editor) => editor.surface!.session.bodyText();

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

function deleteAtEnd(editor: Editor, index: number) {
  const length = text(editor).split('\n')[index]!.length;
  select(editor, index, length);
  editor.surface!.deleteForward();
}

test('the join reaches the other peer, and undo and redo replay', async () => {
  const { alice, bob, converge } = await peers();
  deleteAtEnd(alice, 1);
  converge();
  expect(text(bob)).toBe('S1a\nS1endT1\nT2\nS2b');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('S1a\nS1end\nT1\nT2\nS2b');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('S1a\nS1endT1\nT2\nS2b');
  await reopenMatches(bob);
});

test('the join while the other peer types in the first cell keeps both edits', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  deleteAtEnd(alice, 1);
  select(bob, 2, 2);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(alice)).toBe('S1a\nS1endT1!\nT2\nS2b');
  await reopenMatches(alice);
});

test('the join while the other peer types in the joined paragraph converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  deleteAtEnd(alice, 1);
  select(bob, 1, 0);
  bob.surface!.type('>');
  flush();
  pair.resume();
  converge();
  expect(text(alice).startsWith('S1a\n')).toBe(true);
  expect(text(alice).endsWith('\nT2\nS2b')).toBe(true);
  await reopenMatches(alice);
});

test('a join made offline reaches the other peer after a reconnect', async () => {
  const { pair, alice, bob, converge } = await peers();
  pair.pause();
  deleteAtEnd(bob, 1);
  pair.resume();
  converge();
  expect(text(alice)).toBe('S1a\nS1endT1\nT2\nS2b');
  select(alice, 1, 0);
  alice.surface!.type('A');
  converge();
  expect(text(bob)).toBe('S1a\nAS1endT1\nT2\nS2b');
  await reopenMatches(bob);
});

/** "Before" | table [ A1 | A2 ] | "Mid" | table [ C1 | C2 ] / [ C3 | C4 ] | "After". */
const GRID = '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>';
const TWO_TABLES =
  p('Before') +
  `<w:tbl>${GRID}<w:tr>${cell(p('A1'))}${cell(p('A2'))}</w:tr></w:tbl>` +
  p('Mid') +
  `<w:tbl>${GRID}<w:tr>${cell(p('C1'))}${cell(p('C2'))}</w:tr>` +
  `<w:tr>${cell(p('C3'))}${cell(p('C4'))}</w:tr></w:tbl>` +
  p('After');
/** The number of top-level tables in the body. */
const tables = (editor: Editor) => {
  const body = editor.surface!.session.part().root.children[0];
  if (!body || body.kind === 'textValue') return 0;
  return body.children.filter((child) => child.kind === 'table').length;
};

test('the merge of two tables reaches the other peer, and undo and redo replay', async () => {
  const { alice, bob, converge } = await peers(TWO_TABLES);
  deleteAtEnd(alice, 3);
  converge();
  expect(text(bob)).toBe('Before\nA1\nA2\nMidC1\nC2\nC3\nC4\nAfter');
  expect(tables(bob)).toBe(1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(tables(bob)).toBe(2);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(tables(bob)).toBe(1);
  await reopenMatches(bob);
});

test('the merge while the other peer types in a moved row keeps both edits', async () => {
  const { pair, alice, bob, flush, converge } = await peers(TWO_TABLES);
  pair.pause();
  deleteAtEnd(alice, 3);
  select(bob, 6, 2);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(alice)).toBe('Before\nA1\nA2\nMidC1\nC2\nC3!\nC4\nAfter');
  expect(tables(alice)).toBe(1);
  await reopenMatches(alice);
});

/** The same two tables, the second with wider columns and three rows. */
const WIDE = '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
const TWO_GRIDS =
  p('Before') +
  `<w:tbl>${GRID}<w:tr>${cell(p('A1'))}${cell(p('A2'))}</w:tr></w:tbl>` +
  p('Mid') +
  `<w:tbl>${WIDE}<w:tr>${cell(p('C1'))}${cell(p('C2'))}</w:tr>` +
  `<w:tr>${cell(p('C3'))}${cell(p('C4'))}</w:tr></w:tbl>` +
  p('After');
const gridWidths = (editor: Editor) =>
  [
    ...serializeOoxmlPart(editor.surface!.session.part()).matchAll(/<w:gridCol w:w="(\d+)"\/>/g),
  ].map((m) => m[1]);

test('a merge on a new grid reaches the other peer, undo and redo replay, and a cell edit lands', async () => {
  const { pair, alice, bob, flush, converge } = await peers(TWO_GRIDS);
  pair.pause();
  deleteAtEnd(alice, 3);
  select(bob, 5, 2);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(bob)).toBe('Before\nA1\nA2\nMidC1\nC2!\nC3\nC4\nAfter');
  expect(tables(bob)).toBe(1);
  expect(gridWidths(bob)).toEqual(['2000', '1000', '1000', '2000']);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(tables(bob)).toBe(2);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(tables(bob)).toBe(1);
  await reopenMatches(bob);
});
