/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Typing over the whole content of a `contentLocked` control replaces the control (#2402).
// Over a collaboration session the replacement converges with a peer's concurrent edits, one
// undo brings the control back everywhere, and the result survives save and reopen.
//
// `ST_Lock`, ECMA-376 §17.18.49; `sdt` (Block-Level Structured Document Tag), §17.5.2.29;
// `sdt` (Inline-Level Structured Document Tag), §17.5.2.31.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { contentControlsIn } from '@docx-editor.dev/core/store';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('locked-control-type-over', { offlineEditing: true });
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

/** An unlocked control around a locked control around "Inside", in a cell, then "Tail". */
const NESTED_CELL =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>' +
  `<w:sdt><w:sdtPr/><w:sdtContent><w:sdt>${LOCK}<w:sdtContent>${p('Inside')}` +
  `</w:sdtContent></w:sdt></w:sdtContent></w:sdt></w:tc><w:tc>${p('B1')}</w:tc></w:tr></w:tbl>` +
  p('Tail');

const CASES: Array<
  [string, string, [number, number], [number, number], [number, number], string, string, number]
> = [
  [
    'an inline control',
    INLINE,
    [0, 5],
    [0, 10],
    [1, 5],
    'head New tail\nother!',
    'head IGLOO tail\nother!',
    0,
  ],
  [
    'a block control',
    BLOCK,
    [1, 0],
    [1, 6],
    [3, 4],
    'Alpha\nNew\nOmega\nLast!',
    'Alpha\nInside\nOmega\nLast!',
    0,
  ],
  [
    'a locked control in an unlocked control',
    NESTED_CELL,
    [0, 0],
    [0, 6],
    [1, 2],
    'New\nB1!\nTail',
    'Inside\nB1!\nTail',
    1,
  ],
];

for (const [name, body, from, to, peerAt, typed, undone, kept] of CASES) {
  test(`typing over ${name} converges with a peer, undoes, and reopens`, async () => {
    const { pair, alice, bob, flush, converge } = await peers(body);
    const before = controls(alice);
    pair.pause();
    select(alice, from, to);
    alice.surface!.type('New');
    expect(alice.surface!.state().lastRejection ?? null).toBeNull();
    select(bob, peerAt, peerAt);
    bob.surface!.type('!');
    flush();
    pair.resume();
    converge();
    expect(controls(bob)).toBe(kept);
    expect(bob.surface!.session.bodyText()).toBe(typed);

    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converge();
    expect(controls(bob)).toBe(before);
    expect(bob.surface!.session.bodyText()).toBe(undone);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    converge();
    expect(bob.surface!.session.bodyText()).toBe(typed);
    const reopened = mount({ document: new Uint8Array(await bob.save()) });
    expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
      saveReopenDigest(bob.surface!.session.currentPackage())
    );
  });
}

test('both peers type over the same control at once and converge on one replacement', async () => {
  const { pair, alice, bob, flush, converge } = await peers(BLOCK);
  pair.pause();
  select(alice, [1, 0], [1, 6]);
  alice.surface!.type('A');
  select(bob, [1, 0], [1, 6]);
  bob.surface!.type('B');
  flush();
  pair.resume();
  converge();
  expect(controls(alice)).toBe(0);
  // Both replacements keep their text, in one paragraph where the control was.
  expect(alice.surface!.session.bodyText()).toBe('Alpha\nBA\nOmega\nLast');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.surface!.session.bodyText()).toBe('Alpha\nB\nOmega\nLast');
});
