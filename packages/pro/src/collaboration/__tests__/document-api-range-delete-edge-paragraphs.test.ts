/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `Range.delete()` across paragraphs keeps the edge paragraphs (#2410) in a collaboration room.
// A paragraph mark (`p`, ECMA-376 Part 1 §17.3.1.22) goes only with its whole paragraph. A
// browser runtime's deletion and a server agent's deletion reach the peers as ordinary edits,
// converge with a concurrent peer edit, undo in one step, survive a reconnect and a save and
// reopen, and a tracked agent deletion still proposes deleting each covered paragraph mark.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { DocxEditor, type RequestContext } from '@docx-editor.dev/editor-api/browser';
import { DocxEditor as ServerDocxEditor } from '@docx-editor.dev/editor-api';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument } from './document-peer-support';
import { mainPart, packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const p = (text: string, jc: string) =>
  `<w:p><w:pPr><w:jc w:val="${jc}"/></w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
/** "Hello world" (centered) | "Mid" (left) | "Foo bar" (right-aligned) | "End" (both). */
const BODY =
  p('Hello world', 'center') + p('Mid', 'left') + p('Foo bar', 'right') + p('End', 'both');

function mount(document: Uint8Array, collaboration?: Parameters<typeof collaborationModule>[0]) {
  const container = globalThis.document.createElement('div');
  globalThis.document.body.append(container);
  const editor = createDocxEditor({
    container,
    document,
    author: 'Writer',
    modules: collaboration ? [reviewModule(), collaborationModule(collaboration)] : [],
  });
  const runtime = DocxEditor.createBrowser(editor);
  cleanups.push(() => {
    runtime.dispose();
    editor.destroy();
    container.remove();
  });
  return { editor, runtime };
}

async function room() {
  const harness = createPeerHarness('api-range-delete-edge-paragraphs', { offlineEditing: true });
  cleanups.push(() => harness.cleanup());
  const pair = await harness.pair(zipDocument(BODY));
  pair.alice.detach();
  pair.bob.detach();
  const alice = mount(pair.alice.room.document, { session: pair.alice.room.session });
  const bob = mount(pair.bob.room.document, { session: pair.bob.room.session });
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    expect(packageFingerprint(alice.editor.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.editor.surface!.session.currentPackage())
    );
  };
  return { harness, pair, alice, bob, flush, converge };
}

const text = (editor: Editor) => editor.surface!.session.bodyText();
const xml = (editor: Editor) =>
  serializeOoxmlPart(mainPart(editor.surface!.session.currentPackage()));
const alignments = (editor: Editor) =>
  [...xml(editor).matchAll(/<w:jc w:val="(\w+)"\/>/g)].map((match) => match[1]);

/** Delete from the first match of `from` through the first match of `to`. */
const deleteBetween = (from: string, to: string) => async (context: RequestContext) => {
  const body = context.document.body;
  body.search(from).getFirst().expandTo(body.search(to).getFirst()).delete();
  await context.sync();
};

async function reopenMatches(editor: Editor) {
  const reopened = mount(new Uint8Array(await editor.save()));
  expect(saveReopenDigest(reopened.editor.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(editor.surface!.session.currentPackage())
  );
  expect(text(reopened.editor)).toBe(text(editor));
}

test('a browser deletion keeps both edges while the peer types into the last, and undo replays', async () => {
  const r = await room();
  r.pair.pause();
  await r.alice.runtime.run(deleteBetween('world', 'Foo'));
  expect(text(r.alice.editor)).toBe('Hello \n bar\nEnd');
  await r.bob.runtime.run(async (context) => {
    context.document.body.search('bar').getFirst().insertText('!', 'After');
    await context.sync();
  });
  r.flush();
  r.pair.resume();
  r.converge();
  expect(text(r.bob.editor)).toBe('Hello \n bar!\nEnd');
  expect(alignments(r.bob.editor)).toEqual(['center', 'right', 'both']);

  expect(r.alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  r.converge();
  expect(text(r.bob.editor)).toBe('Hello world\nMid\nFoo bar!\nEnd');
  expect(r.alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  r.converge();
  expect(text(r.alice.editor)).toBe('Hello \n bar!\nEnd');
  await reopenMatches(r.bob.editor);
});

test('a peer deleting the middle paragraph concurrently converges', async () => {
  const r = await room();
  r.pair.pause();
  await r.alice.runtime.run(deleteBetween('world', 'Foo'));
  await r.bob.runtime.run(async (context) => {
    context.document.body.search('Mid').getFirst().paragraphs.getFirst().delete();
    await context.sync();
  });
  r.flush();
  r.pair.resume();
  r.converge();
  expect(text(r.alice.editor)).toBe('Hello \n bar\nEnd');
  await reopenMatches(r.alice.editor);
});

test('a server agent deletion from a paragraph start reaches the peers, also after a reconnect', async () => {
  const r = await room();
  const agentPeer = await r.harness.join(r.pair.alice, 'Agent');
  agentPeer.detach();
  const agent = await ServerDocxEditor.createCollaborative(
    agentPeer.room.document,
    agentPeer.room.session,
    { author: 'Agent' }
  );
  cleanups.push(() => agent.dispose());
  r.pair.pause();
  await agent.run(deleteBetween('Hello', 'Foo'));
  agentPeer.room.session.flushPendingJournals();
  await r.bob.runtime.run(async (context) => {
    context.document.body.paragraphs.getLast().insertText('Last ', 'Start');
    await context.sync();
  });
  r.flush();
  r.pair.resume();
  r.converge();
  expect(text(r.bob.editor)).toBe(' bar\nLast End');
  expect(alignments(r.bob.editor)).toEqual(['right', 'both']);
  await reopenMatches(r.alice.editor);
});

test('a tracked server agent deletion proposes deleting each covered paragraph mark', async () => {
  const r = await room();
  const agentPeer = await r.harness.join(r.pair.alice, 'Agent');
  agentPeer.detach();
  const agent = await ServerDocxEditor.createCollaborative(
    agentPeer.room.document,
    agentPeer.room.session,
    { author: 'Agent' }
  );
  cleanups.push(() => agent.dispose());
  await agent.run(async (context) => {
    context.document.changeTrackingMode = 'TrackMineOnly';
    await context.sync();
    await deleteBetween('world', 'Mid')(context);
  });
  agentPeer.room.session.flushPendingJournals();
  r.converge();
  const marks = xml(r.bob.editor).match(/<w:pPr><w:jc w:val="\w+"\/><w:rPr><w:del /g) ?? [];
  expect(marks).toHaveLength(1);
  expect(xml(r.bob.editor)).toContain('<w:delText>world</w:delText>');
  expect(xml(r.bob.editor)).toContain('<w:delText>Mid</w:delText>');
  await reopenMatches(r.bob.editor);
});
