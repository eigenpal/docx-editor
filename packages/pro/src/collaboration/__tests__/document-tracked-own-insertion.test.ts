/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A tracked edit through the document API that rewrites the author's own pending insertion,
// on two collaborating editors.
//
// The words the edit removes from that insertion leave rather than being struck, as they do
// when the author types, and the new words are the author's insertion. Each test makes the
// peers diverge, then checks that they converge on the same text and save the same bytes.

import { afterAll, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const ADDRESS =
  '<w:p><w:r><w:t xml:space="preserve">Acme Ltd </w:t></w:r>' +
  '<w:ins w:id="1" w:author="Writer" w:date="2026-09-01T00:00:00Z">' +
  '<w:r><w:t>1 Main Street</w:t></w:r></w:ins></w:p>' +
  '<w:p><w:r><w:t>Signed</w:t></w:r></w:p>';

async function room(body = ADDRESS) {
  const harness = createPeerHarness('tracked-own-insertion', { offlineEditing: true });
  const pair = await harness.pair(zipDocument(body));
  const peers = [pair.alice, pair.bob].map((peer, index) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    return {
      ...peer,
      editor,
      runtime: DocxEditor.createBrowser(editor, { author: index === 0 ? 'Writer' : 'Reviewer' }),
      container,
    };
  });
  return {
    pair,
    peers,
    sync() {
      for (const peer of peers) peer.room.session.flushPendingJournals();
    },
    async savedXml() {
      const saved = await Promise.all(
        peers.map(async (peer) => new Uint8Array(await peer.editor.save()))
      );
      return saved.map((bytes) => strFromU8(unzipSync(bytes)['word/document.xml']!));
    },
    close() {
      for (const peer of peers) {
        peer.runtime.dispose();
        peer.editor.destroy();
        peer.container.remove();
      }
      harness.cleanup();
    },
  };
}

type Runtime = ReturnType<typeof DocxEditor.createBrowser>;

async function proposed(runtime: Runtime): Promise<string> {
  return runtime.run(async (context) => {
    const current = context.document.body.paragraphs.getFirst().getReviewedText('Current');
    await context.sync();
    return current.value;
  });
}

async function rewrite(runtime: Runtime, find: string, text: string): Promise<void> {
  await runtime.run(async (context) => {
    const found = context.document.body.search(find);
    found.load('items');
    await context.sync();
    context.document.changeTrackingMode = 'TrackMineOnly';
    found.items[0]!.insertText(text, 'Replace');
    await context.sync();
  });
}

test("the author's rewrite of their own insertion replicates without a strike", async () => {
  const r = await room();
  try {
    const [writer] = r.peers;
    await rewrite(writer!.runtime, 'Main', 'High');
    r.sync();
    for (const peer of r.peers) expect(await proposed(peer.runtime)).toBe('Acme Ltd 1 High Street');
    const xml = await r.savedXml();
    expect(xml[0]).toBe(xml[1]!);
    expect(xml[0]).not.toContain('Main');
    expect(xml[0]).not.toContain('w:del');
  } finally {
    r.close();
  }
});

test('a rewrite made while a peer accepts the insertion converges', async () => {
  const r = await room();
  try {
    const [writer, reviewer] = r.peers;
    r.pair.pause();
    await rewrite(writer!.runtime, 'Main', 'High');
    await reviewer!.runtime.run(async (context) => {
      const revisions = context.document.body.revisions;
      revisions.load('items');
      await context.sync();
      revisions.resolve('accept', revisions.items);
      await context.sync();
    });
    r.pair.resume();
    r.sync();
    const texts = await Promise.all(r.peers.map((peer) => proposed(peer.runtime)));
    expect(texts[0]).toBe(texts[1]!);
    expect(texts[0]).toContain('High');
    expect(texts[0]).not.toContain('Main');
    const xml = await r.savedXml();
    expect(xml[0]).toBe(xml[1]!);
  } finally {
    r.close();
  }
});

test('a rewrite made while a peer rejects the insertion converges', async () => {
  const r = await room();
  try {
    const [writer, reviewer] = r.peers;
    r.pair.pause();
    await rewrite(writer!.runtime, 'Main', 'High');
    await reviewer!.runtime.run(async (context) => {
      const revisions = context.document.body.revisions;
      revisions.load('items');
      await context.sync();
      revisions.resolve('reject', revisions.items);
      await context.sync();
    });
    r.pair.resume();
    r.sync();
    const texts = await Promise.all(r.peers.map((peer) => proposed(peer.runtime)));
    expect(texts[0]).toBe(texts[1]!);
    expect(texts[0]).not.toContain('Main');
    const xml = await r.savedXml();
    expect(xml[0]).toBe(xml[1]!);
  } finally {
    r.close();
  }
});

test('a rewrite made while a peer strikes words in the insertion converges', async () => {
  const r = await room();
  try {
    const [writer, reviewer] = r.peers;
    r.pair.pause();
    await rewrite(writer!.runtime, 'Main', 'High');
    await rewrite(reviewer!.runtime, 'Street', 'Road');
    r.pair.resume();
    r.sync();
    const texts = await Promise.all(r.peers.map((peer) => proposed(peer.runtime)));
    expect(texts[0]).toBe(texts[1]!);
    expect(texts[0]).toBe('Acme Ltd 1 High Road');
    const xml = await r.savedXml();
    expect(xml[0]).toBe(xml[1]!);
    // The reviewer's strike of the writer's words stays a decision; the writer's own do not.
    expect(xml[0]).toContain('Street');
    expect(xml[0]).not.toContain('Main');
  } finally {
    r.close();
  }
});

test('undo and redo move the rewrite on both peers in one step', async () => {
  const r = await room();
  try {
    const [writer] = r.peers;
    const before = await r.savedXml();
    await rewrite(writer!.runtime, 'Main', 'High');
    r.sync();
    const after = await r.savedXml();
    expect(after[1]).toBe(after[0]!);
    expect(writer!.editor.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    for (const peer of r.peers) expect(await proposed(peer.runtime)).toBe('Acme Ltd 1 Main Street');
    expect(await r.savedXml()).toEqual(before);
    expect(writer!.editor.exec({ type: 'redo' }).ok).toBe(true);
    r.sync();
    expect(await r.savedXml()).toEqual(after);
  } finally {
    r.close();
  }
});

test("deleting the author's whole insertion replicates and leaves no revision", async () => {
  const r = await room();
  try {
    const [writer] = r.peers;
    await rewrite(writer!.runtime, '1 Main Street', '');
    r.sync();
    for (const peer of r.peers) expect(await proposed(peer.runtime)).toBe('Acme Ltd ');
    const xml = await r.savedXml();
    expect(xml[0]).toBe(xml[1]!);
    expect(xml[0]).not.toMatch(/<w:(ins|del)\b/);
  } finally {
    r.close();
  }
});

test('a rewrite inside a content control stays in the control on both peers', async () => {
  const r = await room(
    '<w:p><w:r><w:t xml:space="preserve">Party: </w:t></w:r><w:sdt><w:sdtPr/><w:sdtContent>' +
      '<w:r><w:t>Acme Ltd</w:t></w:r></w:sdtContent></w:sdt></w:p>' +
      '<w:p><w:r><w:t>Signed</w:t></w:r></w:p>'
  );
  try {
    const [writer, reviewer] = r.peers;
    await rewrite(writer!.runtime, 'Acme Ltd', 'Beta LLC');
    r.sync();
    r.pair.pause();
    await rewrite(writer!.runtime, 'Beta LLC', 'Gamma Inc');
    await reviewer!.runtime.run(async (context) => {
      context.document.body.paragraphs.getLast().insertText(' here', 'End');
      await context.sync();
    });
    r.pair.resume();
    r.sync();
    for (const peer of r.peers) expect(await proposed(peer.runtime)).toBe('Party: Gamma Inc');
    const xml = await r.savedXml();
    expect(xml[0]).toBe(xml[1]!);
    expect(/<w:sdtContent>(.*)<\/w:sdtContent>/.exec(xml[0]!)?.[1]).toContain('Gamma Inc');
    expect(xml[0]).not.toContain('Beta LLC');
    expect(xml[0]).toContain('Signed here');
  } finally {
    r.close();
  }
});
