/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `Range.insertText(text, 'Replace')` across a paragraph mark on two collaborating editors. The
// new text takes the run properties (`rPr`, ECMA-376 Part 1 §17.3.2.28) of the first replaced
// character. The peers converge on that text and its formatting through concurrent typing,
// undo, and redo.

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

const BIG = '<w:b/><w:sz w:val="32"/>';
const BODY =
  `<w:p><w:r><w:rPr>${BIG}</w:rPr><w:t>Bold title</w:t></w:r></w:p>` +
  '<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Second line</w:t></w:r></w:p>' +
  '<w:p><w:r><w:t>Body words</w:t></w:r></w:p>';

async function room() {
  const harness = createPeerHarness('replace-run-format', { offlineEditing: true });
  const pair = await harness.pair(zipDocument(BODY));
  const peers = [pair.alice, pair.bob].map((peer) => {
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
      runtime: DocxEditor.createBrowser(editor, { author: 'Writer' }),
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

const HEADING_RUN = `<w:r><w:rPr>${BIG}</w:rPr><w:t>Heading</w:t></w:r>`;

test('a replacement across paragraphs converges with its formatting through typing, undo, and redo', async () => {
  const r = await room();
  try {
    const [alice, bob] = r.peers;
    r.pair.pause();
    await alice!.runtime.run(async (context) => {
      const body = context.document.body;
      body
        .search('Bold title')
        .getFirst()
        .expandTo(body.search('Second line').getFirst())
        .insertText('Heading', 'Replace');
      await context.sync();
    });
    await bob!.runtime.run(async (context) => {
      context.document.body.paragraphs.getLast().insertText(' more', 'End');
      await context.sync();
    });
    r.pair.resume();
    r.sync();
    const [left, right] = await r.savedXml();
    expect(left).toBe(right!);
    expect(left).toContain(HEADING_RUN);
    expect(left).toContain('Body words more');

    expect(alice!.editor.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    const [undone, undoneRight] = await r.savedXml();
    expect(undone).toBe(undoneRight!);
    expect(undone).toContain('Second line');
    expect(undone).toContain('Body words more');

    expect(alice!.editor.exec({ type: 'redo' }).ok).toBe(true);
    r.sync();
    const [redone, redoneRight] = await r.savedXml();
    expect(redone).toBe(redoneRight!);
    expect(redone).toContain(HEADING_RUN);
  } finally {
    r.close();
  }
});

async function replaceHeading(runtime: ReturnType<typeof DocxEditor.createBrowser>) {
  await runtime.run(async (context) => {
    const body = context.document.body;
    body
      .search('Bold title')
      .getFirst()
      .expandTo(body.search('Second line').getFirst())
      .insertText('Heading', 'Replace');
    await context.sync();
  });
}

test('typing inside the replaced paragraphs while offline converges after reconnect', async () => {
  const r = await room();
  try {
    const [alice, bob] = r.peers;
    r.pair.pause();
    await replaceHeading(alice!.runtime);
    await bob!.runtime.run(async (context) => {
      context.document.body.search('Second').getFirst().insertText(' typed', 'After');
      await context.sync();
    });
    r.pair.resume();
    r.sync();
    const [left, right] = await r.savedXml();
    expect(left).toBe(right!);
    expect(left).toContain('<w:t>Heading');
    expect(left).toContain('Body words');
  } finally {
    r.close();
  }
});

test('a deletion of the replaced text while offline converges after reconnect', async () => {
  const r = await room();
  try {
    const [alice, bob] = r.peers;
    r.pair.pause();
    await replaceHeading(alice!.runtime);
    await bob!.runtime.run(async (context) => {
      context.document.body.search('Bold title').getFirst().delete();
      await context.sync();
    });
    r.pair.resume();
    r.sync();
    const [left, right] = await r.savedXml();
    expect(left).toBe(right!);
    expect(left).toContain('Body words');
  } finally {
    r.close();
  }
});
