/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A column moved with the column grip and its options menu over a collaboration session: the
// move converges with the other peer's typing in the moved column, one undo puts it back for
// both, a peer that deletes the column while the grip has the focus sends the focus back to the
// pages, and the order survives save and reopen.
//
// `gridCol` (Grid Column), ECMA-376 Part 1, 17.4.16, `CT_TblGridCol`.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextFromLayout } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-column-handle', { offlineEditing: true });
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
const tc = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;
const tr = (n: number) => `<w:tr>${tc(`A${n}`)}${tc(`B${n}`)}${tc(`C${n}`)}</w:tr>`;
const TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/>' +
  `</w:tblGrid>${tr(1)}${tr(2)}</w:tbl>`;
const BODY = p('before') + TABLE + p('after');

/** The second row's cell texts, in grid order. */
function order(editor: Editor): string[] {
  const layout = editor.surface!.layout();
  const table = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
  if (!table || table.kind !== 'table') throw new Error('expected a table');
  return table.rows[1]!.cells.map((cell) => {
    const block = cell.blocks[0]!;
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
  container.querySelector<HTMLButtonElement>('.docx-table-column-handle')!;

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

test('a grip move converges with typing in the moved column, and undo takes it back', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  caretIn(alice.editor, 'A2');
  press(grip(alice.container), 'ArrowRight');
  expect(order(alice.editor)).toEqual(['B2', 'A2', 'C2']);
  caretIn(bob.editor, 'A2', 2);
  bob.editor.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(order(bob.editor)).toEqual(['B2', 'A2!', 'C2']);

  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(order(bob.editor)).toEqual(['A2!', 'B2', 'C2']);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(order(bob.editor)).toEqual(['B2', 'A2!', 'C2']);

  const reopened = mount({ document: new Uint8Array(await bob.editor.save()) });
  expect(order(reopened.editor)).toEqual(order(bob.editor));
  expect(saveReopenDigest(reopened.editor.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.editor.surface!.session.currentPackage())
  );
});

test('concurrent grip moves of different columns keep every column once', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  caretIn(alice.editor, 'A2');
  press(grip(alice.container), 'ArrowRight');
  caretIn(bob.editor, 'C2');
  press(grip(bob.container), 'ArrowLeft');
  flush();
  pair.resume();
  converge();
  expect([...order(alice.editor)].sort()).toEqual(['A2', 'B2', 'C2']);
  expect(order(bob.editor)).toEqual(order(alice.editor));
});

test('a menu delete while the other peer types in that column converges on the deletion', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  caretIn(alice.editor, 'B2');
  alice.container.querySelector<HTMLButtonElement>('.docx-table-column-options')!.click();
  alice.container
    .querySelector<HTMLButtonElement>('.docx-table-handle-menu [data-action="delete"]')!
    .click();
  caretIn(bob.editor, 'B1', 1);
  bob.editor.surface!.type('x');
  flush();
  pair.resume();
  converge();
  expect(order(bob.editor)).toEqual(['A2', 'C2']);
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(order(bob.editor)).toEqual(['A2', 'B2', 'C2']);
});

test('a focused grip whose column the other peer deletes returns the focus to the pages', async () => {
  const { alice, bob, converge } = await peers();
  caretIn(alice.editor, 'B2');
  const focused = grip(alice.container);
  focused.focus();
  expect(document.activeElement).toBe(focused);
  // The other peer deletes with the command, which takes no focus in this shared document.
  caretIn(bob.editor, 'B2');
  expect(bob.editor.exec({ type: 'deleteColumn' }).ok).toBe(true);
  converge();
  expect(order(alice.editor)).toEqual(['A2', 'C2']);
  expect(document.activeElement).toBe(alice.container.querySelector('.docx-pages'));
});
