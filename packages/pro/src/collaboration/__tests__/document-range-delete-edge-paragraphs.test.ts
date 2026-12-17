/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Backspace, Delete, and Cut over a range across paragraphs keep the edge paragraphs (#2400),
// over a collaboration session. A paragraph mark (`p`, ECMA-376 Part 1 §17.3.1.22) goes only
// with its whole paragraph: a range from inside the first paragraph keeps both edges, and one
// from its start removes the paragraphs before the last. A peer's concurrent typing converges,
// undo and redo replay on both sides, and the result survives a reconnect and save and reopen.

import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('range-delete-edge-paragraphs', { offlineEditing: true });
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

const p = (text: string, jc: string) =>
  `<w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
/** "Hello world" (centered) | "Mid" (left) | "Foo bar" (right-aligned) | "End" (both). */
const BODY =
  p('Hello world', 'center') + p('Mid', 'left') + p('Foo bar', 'right') + p('End', 'both');

const text = (editor: Editor) => editor.surface!.session.bodyText();
/** The alignment of each body paragraph, in order. */
const alignments = (editor: Editor) =>
  [
    ...serializeOoxmlPart(mainPart(editor.surface!.session.currentPackage())).matchAll(
      /<w:jc w:val="(\w+)"\/>/g
    ),
  ].map((match) => match[1]);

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
  expect(text(reopened)).toBe(text(editor));
}

test('both edge paragraphs stay while the other peer types into the last, and undo replays', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  // "world¶Mid¶Foo " goes; "Hello " and "bar" stay apart.
  select(alice, 0, 6, 2, 4);
  alice.surface!.deleteBackward();
  expect(text(alice)).toBe('Hello \nbar\nEnd');
  select(bob, 2, 7);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(bob)).toBe('Hello \nbar!\nEnd');
  expect(alignments(bob)).toEqual(['center', 'right', 'both']);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('Hello world\nMid\nFoo bar!\nEnd');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(text(alice)).toBe('Hello \nbar!\nEnd');
  await reopenMatches(bob);
});

test('removing whole paragraphs converges while the other peer types into one of them', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  // From the start of "Hello world" to "Foo b": the paragraphs before "Foo bar" go whole.
  select(alice, 0, 0, 2, 5);
  alice.surface!.deleteForward();
  expect(text(alice)).toBe('ar\nEnd');
  select(bob, 1, 3);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(alice).endsWith('ar\nEnd')).toBe(true);
  expect(text(alice)).not.toContain('Hello');
  expect(alignments(alice).slice(-2)).toEqual(['right', 'both']);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toContain('Hello world');
  expect(text(bob)).toContain('Foo bar');
  await reopenMatches(alice);
});

test('a concurrent deletion of the middle paragraph by the other peer converges', async () => {
  const { pair, alice, bob, flush, converge } = await peers();
  pair.pause();
  select(alice, 0, 6, 2, 4);
  alice.surface!.deleteForward();
  select(bob, 1, 0, 2, 0);
  bob.surface!.deleteForward();
  flush();
  pair.resume();
  converge();
  expect(text(alice)).toContain('Hello ');
  expect(text(alice)).toContain('bar');
  await reopenMatches(alice);
});

test('the kept paragraphs survive a reconnect, and both peers type into them', async () => {
  const { pair, alice, bob, converge } = await peers();
  pair.pause();
  select(bob, 0, 6, 2, 4);
  bob.surface!.deleteBackward();
  pair.resume();
  converge();
  expect(text(alice)).toBe('Hello \nbar\nEnd');
  select(alice, 0, 6);
  alice.surface!.type('A');
  select(bob, 1, 0);
  bob.surface!.type('B');
  converge();
  expect(text(bob)).toBe('Hello A\nBbar\nEnd');
  await reopenMatches(bob);
});

test('a complete deletion keeps the empty final mark and includes peer edits on undo', async () => {
  const { pair, alice, bob, flush, converge } = await peers(BODY + '<w:p/>');
  pair.pause();
  alice.surface!.selectAll();
  alice.surface!.deleteBackward();
  expect(text(alice)).toBe('');
  select(bob, 1, 3);
  bob.surface!.type('!');
  flush();
  pair.resume();
  converge();
  expect(text(bob)).toBe('');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('Hello world\nMid!\nFoo bar\nEnd\n');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(text(bob)).toBe('');
  await reopenMatches(bob);
});

test('whole-body deletion publishes each bookmark and table removal to a peer', async () => {
  const marker = '<w:bookmarkStart w:id="3" w:name="target"/>';
  const before = '<w:p>' + marker + '<w:r><w:t>Start</w:t></w:r></w:p><w:bookmarkEnd w:id="3"/>';
  const grid =
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
    '<w:tr><w:tc>' +
    p('Cell', 'left') +
    '</w:tc></w:tr></w:tbl>';
  const { alice, bob, converge } = await peers(before + grid + '<w:p/>');
  const xml = () => serializeOoxmlPart(bob.surface!.session.part());
  alice.surface!.selectAll();
  alice.surface!.deleteBackward();
  converge();
  expect(text(bob)).toBe('');
  expect(xml()).not.toContain('bookmark');
  expect(xml()).not.toContain('<w:tbl');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(xml()).toContain('bookmarkStart');
  expect(text(bob)).toContain('Cell');
  await reopenMatches(bob);
});
