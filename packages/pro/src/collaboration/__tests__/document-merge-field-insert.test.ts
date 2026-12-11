/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A merge field (MERGEFIELD, ECMA-376 §17.16.5.35) inserted with its shown result through the
// editing API, across two live peers (#2169).
import { afterAll, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  DocxEditor,
  type DocxEditorRuntime,
  type RequestContext,
} from '@docx-editor.dev/editor-api/browser';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument } from './document-peer-support';

const registered = !GlobalRegistrator.isRegistered;
if (registered) GlobalRegistrator.register();
afterAll(() => {
  if (registered) GlobalRegistrator.unregister();
});

const SAMPLE = () =>
  zipDocument(
    '<w:p><w:r><w:t xml:space="preserve">See figure here.</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Second paragraph.</w:t></w:r></w:p>'
  );

async function room() {
  const harness = createPeerHarness('merge-field', { offlineEditing: true });
  const pair = await harness.pair(SAMPLE());
  const peers = [pair.alice, pair.bob].map((peer, index) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    const author = index === 0 ? 'Merge agent' : 'Reviewer';
    return { ...peer, editor, runtime: DocxEditor.createBrowser(editor, { author }), container };
  });
  return {
    pair,
    harness,
    peers,
    sync() {
      for (const peer of peers) peer.room.session.flushPendingJournals();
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

async function fieldCodes(c: RequestContext): Promise<string[]> {
  c.document.body.fields.load('items');
  await c.sync();
  for (const field of c.document.body.fields.items) field.load('code');
  await c.sync();
  return c.document.body.fields.items.map((field) => field.code.trim());
}

async function insertMergeField(runtime: DocxEditorRuntime): Promise<void> {
  await runtime.run(async (c) => {
    const field = c.document.body
      .search('figure')
      .getFirst()
      .insertField('After', 'MergeField', 'FirstName \\* MERGEFORMAT');
    await c.sync();
    field.result.insertText('«FirstName»', 'Replace');
    await c.sync();
  });
}

async function bodyText(runtime: DocxEditorRuntime): Promise<string> {
  let text = '';
  await runtime.run(async (c) => {
    c.document.body.load('text');
    await c.sync();
    text = c.document.body.text;
  });
  return text;
}

test('a merge field converges with concurrent edits, undo, redo, reopen, and reconnect', async () => {
  const r = await room();
  try {
    r.pair.pause();
    await insertMergeField(r.peers[0]!.runtime);
    await r.peers[1]!.runtime.run(async (c) => {
      c.document.body.search('here').getFirst().insertText('right ', 'Before');
      c.document.body.paragraphs.getLast().insertText(' Edited.', 'End');
      await c.sync();
    });
    r.sync();
    r.pair.resume();
    r.sync();
    for (const peer of r.peers) {
      expect(await bodyText(peer.runtime)).toBe(
        'See figure«FirstName» right here.\rSecond paragraph. Edited.'
      );
      await peer.runtime.run(async (c) => {
        expect(await fieldCodes(c)).toEqual(['MERGEFIELD FirstName \\* MERGEFORMAT']);
      });
      const reopened = DocxEditor.createServer(new Uint8Array(await peer.editor.save()), {
        author: 'Reader',
      });
      const runtime = await reopened;
      try {
        await runtime.run(async (c) => {
          expect(await fieldCodes(c)).toEqual(['MERGEFIELD FirstName \\* MERGEFORMAT']);
          c.document.body.load('text');
          await c.sync();
          expect(c.document.body.text).toContain('figure«FirstName»');
        });
      } finally {
        runtime.dispose();
      }
    }

    // One run is one undo step: undo takes the field and its result back on both peers, and
    // redo brings both back.
    const editor = r.peers[0]!.editor;
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    r.sync();
    for (const peer of r.peers)
      expect(await bodyText(peer.runtime)).toBe(
        'See figure right here.\rSecond paragraph. Edited.'
      );
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    r.sync();
    for (const peer of r.peers)
      expect(await bodyText(peer.runtime)).toBe(
        'See figure«FirstName» right here.\rSecond paragraph. Edited.'
      );
  } finally {
    r.close();
  }
});

test('the other peer deletes the text around a merge field while it is inserted', async () => {
  const r = await room();
  try {
    r.pair.pause();
    await insertMergeField(r.peers[0]!.runtime);
    await r.peers[1]!.runtime.run(async (c) => {
      c.document.body.search('See figure here.').getFirst().delete();
      await c.sync();
    });
    r.sync();
    r.pair.resume();
    r.sync();
    const texts = await Promise.all(r.peers.map((peer) => bodyText(peer.runtime)));
    expect(texts[0]).toBe(texts[1]);
  } finally {
    r.close();
  }
});
