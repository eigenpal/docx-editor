/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A table moved with the keyboard (#2354) over a collaboration session: the move converges
// with the other peer's typing in the table and beside it, one undo puts it back for both, and
// the order survives save and reopen.
//
// `tbl` (Table), ECMA-376 §17.4.37, `CT_Tbl`.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextFromLayout } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('keyboard-table-move', { offlineEditing: true });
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
const TABLE = `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${p('cell')}</w:tc></w:tr></w:tbl>`;
const BODY = p('one') + TABLE + p('two') + p('three') + p('four');

/** Body blocks as text, the table as `[T]`. */
function order(editor: Editor): string[] {
  const layout = editor.surface!.layout();
  return layout.pages
    .flatMap((page) => page.fragments)
    .map((fragment) =>
      fragment.kind === 'table' ? '[T]' : paragraphTextFromLayout(layout, fragment.paragraphId)
    );
}

function caretIn(editor: Editor, text: string, offset = 0) {
  const surface = editor.surface!;
  const paragraphId = surface.session
    .paragraphIds()
    .find((id) => paragraphTextFromLayout(surface.layout(), id) === text)!;
  surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
}

function moveDownByKey(editor: Editor, container: HTMLElement) {
  caretIn(editor, 'cell');
  expect(editor.exec({ type: 'selectTableRegion', region: 'table' }).ok).toBe(true);
  container.querySelector('.docx-pages')!.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'ArrowDown',
      altKey: true,
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    })
  );
}

async function peers(body = BODY) {
  const pair = await harness.pair(zipDocument(body));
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

test('a keyboard move converges with typing in the table and beside it', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  moveDownByKey(alice.editor, alice.container);
  expect(order(alice.editor)).toEqual(['one', 'two', '[T]', 'three', 'four']);
  caretIn(bob.editor, 'cell', 4);
  bob.editor.surface!.type('!');
  caretIn(bob.editor, 'four', 4);
  bob.editor.surface!.type('?');
  flush();
  pair.resume();
  converge();
  expect(order(bob.editor)).toEqual(['one', 'two', '[T]', 'three', 'four?']);
  expect(bob.editor.surface!.session.bodyText()).toContain('cell!');

  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(order(bob.editor)).toEqual(['one', '[T]', 'two', 'three', 'four?']);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(order(bob.editor)).toEqual(['one', 'two', '[T]', 'three', 'four?']);

  const reopened = mount({ document: new Uint8Array(await bob.editor.save()) });
  expect(order(reopened.editor)).toEqual(order(bob.editor));
  expect(saveReopenDigest(reopened.editor.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.editor.surface!.session.currentPackage())
  );
});

test('a keyboard move converges while the other peer deletes the block it moves past', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  moveDownByKey(alice.editor, alice.container);
  const surface = bob.editor.surface!;
  const two = surface.session
    .paragraphIds()
    .find((id) => paragraphTextFromLayout(surface.layout(), id) === 'two')!;
  surface.setSelection({
    anchor: { paragraphId: two, offset: 0 },
    head: { paragraphId: two, offset: 3 },
  });
  surface.deleteBackward();
  flush();
  pair.resume();
  converge();
  expect(order(alice.editor)).toContain('[T]');
  expect(order(alice.editor)).toEqual(order(bob.editor));
});

/** The local name of the element that holds the table in `editor`. */
function tableParent(editor: Editor): string | undefined {
  const surface = editor.surface!;
  const tableId = surface
    .layout()
    .pages.flatMap((page) => page.fragments)
    .find((fragment) => fragment.kind === 'table')!.tableId;
  type Node = ReturnType<typeof surface.session.part>['root'];
  const visit = (node: Node): string | undefined => {
    for (const child of node.children) {
      if (child.kind === 'textValue') continue;
      if (child.id === tableId) return node.localName;
      const found = visit(child as Node);
      if (found) return found;
    }
    return undefined;
  };
  return visit(surface.session.part().root);
}

test('a keyboard move into and out of a content control converges with typing in it', async () => {
  // The control (`sdt`, ECMA-376 §17.5.2.29) is transparent: the table stops between its
  // paragraphs, then leaves it at its edge.
  const control = `<w:sdt><w:sdtPr/><w:sdtContent>${p('S1')}${p('S2')}</w:sdtContent></w:sdt>`;
  const { pair, alice, bob, flush, converge } = await peers(
    p('one') + TABLE + control + p('two') + p('three')
  );
  pair.pause();
  moveDownByKey(alice.editor, alice.container);
  expect(order(alice.editor)).toEqual(['one', 'S1', '[T]', 'S2', 'two', 'three']);
  caretIn(bob.editor, 'S1', 2);
  bob.editor.surface!.type('!');
  caretIn(bob.editor, 'S2', 2);
  bob.editor.surface!.type('?');
  flush();
  pair.resume();
  converge();
  expect(order(bob.editor)).toEqual(['one', 'S1!', '[T]', 'S2?', 'two', 'three']);
  expect(tableParent(bob.editor)).toBe('sdtContent');

  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(order(bob.editor)).toEqual(['one', '[T]', 'S1!', 'S2?', 'two', 'three']);
  expect(tableParent(bob.editor)).toBe('body');
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(tableParent(bob.editor)).toBe('sdtContent');

  moveDownByKey(alice.editor, alice.container);
  converge();
  expect(order(bob.editor)).toEqual(['one', 'S1!', 'S2?', '[T]', 'two', 'three']);
  expect(tableParent(bob.editor)).toBe('body');

  const reopened = mount({ document: new Uint8Array(await bob.editor.save()) });
  expect(order(reopened.editor)).toEqual(order(bob.editor));
  expect(saveReopenDigest(reopened.editor.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.editor.surface!.session.currentPackage())
  );
});

test('a keyboard move into a content control converges while the other peer removes it', async () => {
  const control = `<w:sdt><w:sdtPr/><w:sdtContent>${p('S1')}${p('S2')}</w:sdtContent></w:sdt>`;
  const { pair, alice, bob, flush, converge } = await peers(p('one') + TABLE + control + p('two'));
  pair.pause();
  moveDownByKey(alice.editor, alice.container);
  const surface = bob.editor.surface!;
  const id = (text: string) =>
    surface.session
      .paragraphIds()
      .find((at) => paragraphTextFromLayout(surface.layout(), at) === text)!;
  surface.setSelection({
    anchor: { paragraphId: id('S1'), offset: 0 },
    head: { paragraphId: id('S2'), offset: 2 },
  });
  surface.deleteBackward();
  flush();
  pair.resume();
  converge();
  // Deleting all of its text keeps the control with an empty first and last paragraph (#2406),
  // and a block that a peer adds to the control meanwhile stays (#2396): the table that entered
  // it stays between the two paragraphs. Both peers keep the same document.
  expect(order(alice.editor)).toEqual(order(bob.editor));
  expect(order(bob.editor)).toEqual(['one', '', '[T]', '', 'two']);
});
