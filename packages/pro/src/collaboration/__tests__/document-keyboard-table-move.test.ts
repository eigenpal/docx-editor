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

test('a keyboard move past a block-level content control converges with typing in it', async () => {
  // The control (`sdt`, ECMA-376 §17.5.2.29) is one block: one step passes it whole.
  const control = `<w:sdt><w:sdtPr/><w:sdtContent>${p('ctl')}</w:sdtContent></w:sdt>`;
  const { pair, alice, bob, flush, converge } = await peers(p('one') + TABLE + control + p('two'));
  pair.pause();
  moveDownByKey(alice.editor, alice.container);
  expect(order(alice.editor)).toEqual(['one', 'ctl', '[T]', 'two']);
  caretIn(bob.editor, 'ctl', 3);
  bob.editor.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(order(bob.editor)).toEqual(['one', 'ctl!', '[T]', 'two']);
  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(order(bob.editor)).toEqual(['one', '[T]', 'ctl!', 'two']);
});
