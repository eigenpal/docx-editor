/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A row moved with the row grip and its menu over a collaboration session: the move converges
// with the other peer's typing in the moved row, one undo puts it back for both, a delete from
// a host table menu (`setTableMenuChrome`) converges with typing in that row, and the order
// survives save and reopen.
//
// `tr` (Table Row), ECMA-376 Part 1, 17.4.78, `CT_Row`.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type TableMenuSession } from '@docx-editor.dev/core/editor';
import { paragraphTextFromLayout } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-row-grip', { offlineEditing: true });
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
  return { editor, container };
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tr = (n: number) => `<w:tr><w:tc>${p(`A${n}`)}</w:tc><w:tc>${p(`B${n}`)}</w:tc></w:tr>`;
const TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `${tr(1)}${tr(2)}${tr(3)}</w:tbl>`;
const BODY = p('before') + TABLE + p('after');

/** The first cell text of each row, top to bottom. */
function order(editor: Editor): string[] {
  const layout = editor.surface!.layout();
  const table = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
  if (!table || table.kind !== 'table') throw new Error('expected a table');
  return table.rows.map((row) => {
    const block = row.cells[0]!.blocks[0]!;
    return block.kind === 'paragraph' ? paragraphTextFromLayout(layout, block.paragraphId) : '';
  });
}

function caretIn(editor: Editor, text: string, offset = 0) {
  const surface = editor.surface!;
  const paragraphId = surface.session
    .paragraphIds()
    .find((id) => paragraphTextFromLayout(surface.layout(), id) === text)!;
  surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

const grip = (container: HTMLElement) =>
  container.querySelector<HTMLButtonElement>('.docx-table-row-handle')!;

function press(target: Element, key: string) {
  target.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}

async function peers() {
  const pair = await harness.pair(zipDocument(BODY));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  });
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    expect(packageFingerprint(alice!.editor.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob!.editor.surface!.session.currentPackage())
    );
  };
  return { pair, alice: alice!, bob: bob!, flush, converge };
}

test('a grip move converges with typing in the moved row, and undo takes it back', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  caretIn(alice.editor, 'A1');
  press(grip(alice.container), 'ArrowDown');
  expect(order(alice.editor)).toEqual(['A2', 'A1', 'A3']);
  caretIn(bob.editor, 'A1', 2);
  bob.editor.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(order(bob.editor)).toEqual(['A2', 'A1!', 'A3']);

  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(order(bob.editor)).toEqual(['A1!', 'A2', 'A3']);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(order(bob.editor)).toEqual(['A2', 'A1!', 'A3']);

  const reopened = mount({ document: new Uint8Array(await bob.editor.save()) });
  expect(order(reopened.editor)).toEqual(order(bob.editor));
  expect(saveReopenDigest(reopened.editor.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.editor.surface!.session.currentPackage())
  );
});

test('a move from the grip menu converges with a concurrent move of another row', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  caretIn(alice.editor, 'A3');
  grip(alice.container).click();
  alice.container
    .querySelector<HTMLButtonElement>('.docx-table-handle-menu [data-action="table.moveRowUp"]')!
    .click();
  caretIn(bob.editor, 'A1');
  press(grip(bob.container), 'ArrowDown');
  flush();
  pair.resume();
  converge();
  expect([...order(alice.editor)].sort()).toEqual(['A1', 'A2', 'A3']);
  expect(order(bob.editor)).toEqual(order(alice.editor));
});

test('a delete from a host table menu converges with typing in that row', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  const sessions: TableMenuSession[] = [];
  alice.editor.setTableMenuChrome({ onRequest: (session) => sessions.push(session) });
  pair.pause();
  caretIn(alice.editor, 'A2');
  grip(alice.container).click();
  expect(sessions.map((session) => session.kind)).toEqual(['row']);
  // The grip selected the row, so the selection command deletes it, as a menu row would.
  expect(alice.editor.exec({ type: 'deleteRow' }).ok).toBe(true);
  sessions[0]!.close();
  caretIn(bob.editor, 'B2', 1);
  bob.editor.surface!.type('x');
  flush();
  pair.resume();
  converge();
  expect(order(bob.editor)).toEqual(['A1', 'A3']);
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(order(bob.editor)).toEqual(['A1', 'A2', 'A3']);
});
