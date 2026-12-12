/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Cut of all of a content control's content removes the control (`sdt`, ECMA-376 Part 1
// §17.5.2.29), over a collaboration session. The cut emits existing operations: the text
// deletion and the control removal. A peer's concurrent typing converges, undo and redo replay
// on both sides, and the result survives a reconnect and save and reopen.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { contentControlsIn } from '@docx-editor.dev/core/store';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('cut-content-control', { offlineEditing: true });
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

/** The Cut command, as the editor menu runs it. */
function cut(editor: Editor): void {
  expect(editor.exec({ type: 'cut' }).ok).toBe(true);
}

test('a cut removes the control on both peers, and undo and redo replay', async () => {
  const { alice, bob, converge } = await peers();
  select(alice, 1, 0, 2, 2);
  cut(alice);
  converge();
  expect(controls(bob)).toBe(0);
  expect(text(bob)).toBe('one\n\ntwo');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(controls(bob)).toBe(1);
  expect(text(bob)).toBe('one\nS1\nS2\ntwo');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(controls(bob)).toBe(0);
  await reopenMatches(bob);
});

test('a cut while the other peer types into the control converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  select(alice, 1, 0, 2, 2);
  cut(alice);
  select(bob, 1, 2);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(alice).startsWith('one\n')).toBe(true);
  expect(text(alice).endsWith('\ntwo')).toBe(true);
  await reopenMatches(alice);
});

test('a cut made offline reaches the other peer after a reconnect', async () => {
  const { pair, alice, bob, converge } = await peers();
  pair.pause();
  select(bob, 1, 0, 2, 2);
  cut(bob);
  pair.resume();
  converge();
  expect(controls(alice)).toBe(0);
  expect(text(alice)).toBe('one\n\ntwo');
  select(alice, 1, 0);
  alice.surface!.type('A');
  converge();
  expect(text(bob)).toBe('one\nA\ntwo');
  await reopenMatches(bob);
});
