/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Latin letters typed after a right-to-left run go in a run without `w:rtl` (ECMA-376 Part 1
// §17.3.2.30) and `w:cs` (§17.3.2.7), over a collaboration session. The write is an existing run
// property edit, so concurrent typing converges, undo and redo replay, and the result survives
// a reconnect and save and reopen.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('typed-text-direction', { offlineEditing: true });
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

const HEBREW = 'שלום';
const BODY =
  `<w:p><w:r><w:rPr><w:rtl/><w:cs/></w:rPr><w:t>${HEBREW}</w:t></w:r>` +
  '<w:r><w:t xml:space="preserve"> end</w:t></w:r></w:p>';

const text = (editor: Editor) => editor.surface!.session.bodyText();
const xml = (editor: Editor) =>
  serializeOoxmlPart(mainPart(editor.surface!.session.currentPackage()));
/** Runs that carry `w:rtl` and hold a Latin letter: none may exist. */
const latinMarkedRtl = (editor: Editor) =>
  [...xml(editor).matchAll(/<w:r>(?:(?!<\/w:r>).)*<\/w:r>/g)].filter(
    ([run]) => run.includes('<w:rtl/>') && /<w:t[^>]*>[^<]*[A-Za-z]/.test(run)
  ).length;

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
}

test('typed Latin text reaches the other peer without w:rtl, and undo and redo replay', async () => {
  const { alice, bob, converge } = await peers();
  select(alice, 0, 4);
  alice.surface!.type('Hi');
  converge();
  expect(text(bob)).toBe(`${HEBREW}Hi end`);
  expect(latinMarkedRtl(bob)).toBe(0);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe(`${HEBREW} end`);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(latinMarkedRtl(bob)).toBe(0);
  await reopenMatches(bob);
});

test('concurrent typing on both sides of the boundary converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  select(alice, 0, 4);
  alice.surface!.type('A');
  select(bob, 0, 2);
  bob.surface!.type('א');
  flush();
  pair.resume();
  converge();
  expect(latinMarkedRtl(alice)).toBe(0);
  await reopenMatches(alice);
});

test('typing made offline reaches the other peer after a reconnect', async () => {
  const { pair, alice, bob, converge } = await peers();
  pair.pause();
  select(bob, 0, 4);
  bob.surface!.type('Bo');
  pair.resume();
  converge();
  expect(text(alice)).toBe(`${HEBREW}Bo end`);
  expect(latinMarkedRtl(alice)).toBe(0);
  await reopenMatches(alice);
});
