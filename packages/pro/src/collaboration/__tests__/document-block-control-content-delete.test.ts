/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Deleting all the text of a block-level content control keeps the control (#2399), over a
// collaboration session. The deletion edits the control's content (`sdtContent`, ECMA-376
// Part 1 §17.5.2.34) and never removes the control (`sdt`, §17.5.2.29), so a peer's concurrent
// typing, new paragraph, or covering deletion converges, undo and redo replay on both sides,
// and the result survives a reconnect and save and reopen.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { contentControlsIn } from '@docx-editor.dev/core/store';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('block-control-content-delete', { offlineEditing: true });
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
/** "one" | control [ "S1" | "S2" ] | "two". */
const BODY =
  p('one') +
  '<w:sdt><w:sdtPr><w:alias w:val="Box"/><w:id w:val="7"/></w:sdtPr><w:sdtContent>' +
  p('S1') +
  p('S2') +
  '</w:sdtContent></w:sdt>' +
  p('two');

const controls = (editor: Editor) =>
  contentControlsIn(mainPart(editor.surface!.session.currentPackage()).root).length;
const text = (editor: Editor) => editor.surface!.session.bodyText();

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
  expect(controls(reopened)).toBe(controls(editor));
}

test('the control stays while the other peer types into it, and undo replays', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  select(alice, 1, 0, 2, 2);
  alice.surface!.deleteBackward();
  expect(text(alice)).toBe('one\n\n\ntwo');
  select(bob, 2, 2);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(controls(bob)).toBe(1);
  expect(text(bob)).toBe('one\n\n!\ntwo');

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('one\nS1\nS2!\ntwo');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(controls(alice)).toBe(1);
  expect(text(alice)).toBe('one\n\n!\ntwo');
  await reopenMatches(bob);
});

test('a paragraph the other peer adds inside the control stays', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  select(alice, 1, 0, 2, 2);
  alice.surface!.deleteForward();
  select(bob, 1, 2);
  bob.surface!.splitParagraph();
  bob.surface!.type('NEW');
  flush();
  pair.resume();
  converge();
  expect(controls(alice)).toBe(1);
  expect(text(alice)).toContain('NEW');
  expect(text(alice).startsWith('one\n')).toBe(true);
  expect(text(alice).endsWith('\ntwo')).toBe(true);
  await reopenMatches(alice);
});

test('a covering deletion by the other peer removes the control on both sides', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  select(alice, 1, 0, 2, 2);
  alice.surface!.deleteForward();
  select(bob, 0, 1, 3, 1);
  bob.surface!.deleteForward();
  flush();
  pair.resume();
  converge();
  expect(controls(alice)).toBe(0);
  expect(text(alice)).not.toContain('S1');
  await reopenMatches(alice);
});

test('the emptied control survives a reconnect, and both peers type into it', async () => {
  const { pair, alice, bob, converge } = await peers();
  pair.pause();
  select(bob, 1, 0, 2, 2);
  bob.surface!.deleteBackward();
  pair.resume();
  converge();
  expect(controls(alice)).toBe(1);
  expect(text(alice)).toBe('one\n\n\ntwo');
  select(alice, 1, 0);
  alice.surface!.type('A');
  select(bob, 2, 0);
  bob.surface!.type('B');
  converge();
  expect(text(bob)).toBe('one\nA\nB\ntwo');
  await reopenMatches(bob);
});
