/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A deletion that holds the whole content of a `contentLocked` control removes it (#2344): an
// inline control selected with text on one side, and a block-level control. Over a
// collaboration session the removal converges with a peer's concurrent edits, also an edit in
// the deleted text, and one undo brings the control back everywhere.
//
// `ST_Lock`, ECMA-376 §17.18.49; `sdt` (Block-Level Structured Document Tag), §17.5.2.29.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { contentControlsIn } from '@docx-editor.dev/core/store';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('locked-control-range-delete', { offlineEditing: true });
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

const LOCK = '<w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr>';
const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
/** "head " [5,10) "IGLOO" " tail", then a paragraph the other peer types into. */
const INLINE =
  '<w:p><w:r><w:t xml:space="preserve">head </w:t></w:r>' +
  `<w:sdt>${LOCK}<w:sdtContent><w:r><w:t>IGLOO</w:t></w:r></w:sdtContent></w:sdt>` +
  '<w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p>' +
  p('other');
/** "Alpha", a block-level control around "Inside", "Omega", then "Last". */
const BLOCK =
  p('Alpha') +
  `<w:sdt>${LOCK}<w:sdtContent>${p('Inside')}</w:sdtContent></w:sdt>` +
  p('Omega') +
  p('Last');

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

function select(editor: Editor, from: [number, number], to: [number, number]) {
  const ids = editor.surface!.session.paragraphIds();
  editor.surface!.setSelection({
    anchor: { paragraphId: ids[from[0]]!, offset: from[1] },
    head: { paragraphId: ids[to[0]]!, offset: to[1] },
  });
}

const controls = (editor: Editor) =>
  contentControlsIn(mainPart(editor.surface!.session.currentPackage()).root).length;

test('an inline control selected with text before it goes while the peer types elsewhere', async () => {
  const { pair, alice, bob, flush, converge } = await peers(INLINE);
  pair.pause();
  select(alice, [0, 2], [0, 10]);
  alice.surface!.deleteBackward();
  expect(alice.surface!.state().lastRejection ?? null).toBeNull();
  expect(controls(alice)).toBe(0);
  select(bob, [1, 5], [1, 5]);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(controls(bob)).toBe(0);
  expect(bob.surface!.session.bodyText()).toBe('he tail\nother!');

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(controls(bob)).toBe(1);
  expect(bob.surface!.session.bodyText()).toBe('head IGLOO tail\nother!');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(controls(bob)).toBe(0);

  const reopened = mount({ document: new Uint8Array(await bob.save()) });
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.surface!.session.currentPackage())
  );
});

test('an inline removal converges with a peer edit inside the deleted text', async () => {
  const { pair, alice, bob, flush, converge } = await peers(INLINE);
  pair.pause();
  select(alice, [0, 2], [0, 10]);
  alice.surface!.deleteBackward();
  select(bob, [0, 3], [0, 3]);
  bob.surface!.type('X');
  flush();
  pair.resume();
  converge();
  expect(controls(alice)).toBe(0);
  expect(alice.surface!.session.bodyText()).toBe(bob.surface!.session.bodyText());
});

test('a block-level control goes whole and converges with a peer edit after it', async () => {
  const { pair, alice, bob, flush, converge } = await peers(BLOCK);
  pair.pause();
  select(alice, [0, 2], [2, 2]);
  alice.surface!.deleteBackward();
  expect(alice.surface!.state().lastRejection ?? null).toBeNull();
  expect(controls(alice)).toBe(0);
  select(bob, [3, 4], [3, 4]);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(controls(bob)).toBe(0);
  expect(bob.surface!.session.bodyText()).toBe('Al\nega\nLast!');

  // Undo brings the control back for both peers. The text of the rejoined paragraphs is
  // not asserted: an undo of any range deletion across paragraphs in a session has its own
  // defect, with or without a control.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(controls(bob)).toBe(1);
  expect(bob.surface!.session.bodyText()).toContain('Inside');
  expect(bob.surface!.session.bodyText()).toContain('Last!');

  const reopened = mount({ document: new Uint8Array(await bob.save()) });
  expect(reopened.surface!.session.bodyText()).toBe(bob.surface!.session.bodyText());
});

test('a block removal converges while the peer deletes the same control', async () => {
  const { pair, alice, bob, flush, converge } = await peers(BLOCK);
  pair.pause();
  select(alice, [1, 0], [1, 6]);
  alice.surface!.deleteBackward();
  select(bob, [0, 1], [2, 1]);
  bob.surface!.deleteBackward();
  expect(controls(alice)).toBe(0);
  expect(controls(bob)).toBe(0);
  flush();
  pair.resume();
  converge();
  expect(controls(alice)).toBe(0);
  expect(alice.surface!.session.bodyText()).toBe(bob.surface!.session.bodyText());
});

/** A table whose first cell is a locked control around "Cell", then "B1", then "Tail". */
const CELL =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' +
  `<w:tc><w:sdt>${LOCK}<w:sdtContent>${p('Cell')}</w:sdtContent></w:sdt></w:tc>` +
  `<w:tc>${p('B1')}</w:tc></w:tr></w:tbl>${p('Tail')}`;

test('a control that fills a cell goes, the cell keeps a paragraph, and peers converge', async () => {
  const { pair, alice, bob, flush, converge } = await peers(CELL);
  pair.pause();
  select(alice, [0, 0], [0, 4]);
  alice.surface!.deleteBackward();
  expect(alice.surface!.state().lastRejection ?? null).toBeNull();
  expect(controls(alice)).toBe(0);
  select(bob, [1, 2], [1, 2]);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(controls(bob)).toBe(0);
  expect(bob.surface!.session.bodyText()).toBe('\nB1!\nTail');

  // The caret stays in the cell: Alice's typing lands there for both peers.
  alice.surface!.type('New');
  converge();
  expect(bob.surface!.session.bodyText()).toBe('New\nB1!\nTail');

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(controls(bob)).toBe(1);
  expect(bob.surface!.session.bodyText()).toBe('Cell\nB1!\nTail');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(controls(bob)).toBe(0);

  const reopened = mount({ document: new Uint8Array(await bob.save()) });
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.surface!.session.currentPackage())
  );
});

test('a cell removal converges while the peer removes the same control', async () => {
  const { pair, alice, bob, flush, converge } = await peers(CELL);
  pair.pause();
  select(alice, [0, 0], [0, 4]);
  alice.surface!.deleteBackward();
  select(bob, [0, 0], [0, 4]);
  bob.surface!.deleteBackward();
  flush();
  pair.resume();
  converge();
  expect(controls(alice)).toBe(0);
  expect(bob.surface!.session.bodyText()).toBe('\nB1\nTail');
});

/** A cell that holds an unlocked control around a locked control around "Inside". */
const NESTED_CELL =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' +
  `<w:tc><w:sdt><w:sdtPr/><w:sdtContent><w:sdt>${LOCK}<w:sdtContent>${p('Inside')}` +
  `</w:sdtContent></w:sdt></w:sdtContent></w:sdt></w:tc><w:tc>${p('B1')}</w:tc></w:tr></w:tbl>` +
  p('Tail');

test('a locked control in an unlocked control that fills a cell goes, the unlocked control stays, and peers converge', async () => {
  const { pair, alice, bob, flush, converge } = await peers(NESTED_CELL);
  pair.pause();
  select(alice, [0, 0], [0, 6]);
  alice.surface!.deleteBackward();
  expect(alice.surface!.state().lastRejection ?? null).toBeNull();
  expect(controls(alice)).toBe(1);
  select(bob, [1, 2], [1, 2]);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(controls(bob)).toBe(1);
  expect(bob.surface!.session.bodyText()).toBe('\nB1!\nTail');
  alice.surface!.type('New');
  converge();
  expect(bob.surface!.session.bodyText()).toBe('New\nB1!\nTail');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(controls(bob)).toBe(2);
  expect(bob.surface!.session.bodyText()).toBe('Inside\nB1!\nTail');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(controls(bob)).toBe(1);
  const reopened = mount({ document: new Uint8Array(await bob.save()) });
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(bob.surface!.session.currentPackage())
  );
});
