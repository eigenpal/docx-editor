/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `w:fldSimple` (CT_SimpleField, ECMA-376 Part 1 §17.16.19) holds its result as children. In a
// shared room, a document API edit of the result's text keeps an equation in that result for both
// participants, and an edit of a field that holds only text synchronizes as before.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule, reviewModule } from '../../index';
import { createPeerHarness, zipDocument } from './document-peer-support';
import { packageFingerprint, saveReopenDigest } from './document-support';

const harness = createPeerHarness('range-field-object-automation', { offlineEditing: true });
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const field = (result: string) =>
  `<w:fldSimple w:instr=" DOCPROPERTY Client ">${result}</w:fldSimple>`;
const EQUATION =
  '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>Kept</m:t></m:r></m:oMath>';

test('a document API edit keeps an object in a field for both participants', async () => {
  const pair = await harness.pair(
    zipDocument(
      `<w:p>${run('One ')}${field(run('cat') + EQUATION)}${run('.')}</w:p>` +
        `<w:p>${run('Two ')}${field(run('dog'))}${run('.')}</w:p>`
    )
  );
  const [alice, bob] = [pair.alice, pair.bob].map((peer, index) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
    });
    const runtime = DocxEditor.createBrowser(editor, { author: index === 0 ? 'Alice' : 'Bob' });
    cleanups.push(() => {
      runtime.dispose();
      editor.destroy();
      container.remove();
    });
    return { editor, runtime, session: peer.room.session };
  }) as [Peer, Peer];

  const replace = (peer: Peer, query: string, text: string) =>
    peer.runtime.run(async (context) => {
      const matches = context.document.body.search(query).load('items');
      await context.sync();
      matches.items[0]!.insertText(text, 'Replace');
      await context.sync();
    });
  const expectBoth = (text: string) => {
    for (const peer of [alice, bob]) peer.session.flushPendingJournals();
    const [left, right] = [alice, bob].map((peer) => peer.editor.surface!.session.currentPackage());
    expect(packageFingerprint(left!)).toBe(packageFingerprint(right!));
    expect(saveReopenDigest(left!)).toEqual(saveReopenDigest(right!));
    for (const { editor } of [alice, bob]) {
      expect(JSON.stringify(editor.surface!.session.part())).toContain('Kept');
      expect(editor.findMatches('cat')).toHaveLength(1);
      expect(editor.findMatches(text)).toHaveLength(1);
    }
  };
  const refusal = {
    code: 'NotSupported',
    debugInfo: { innerError: { code: 'edit.field-structure' } },
  };

  // Both participants edit while apart: only the field that holds plain text changes.
  pair.pause();
  await expect(replace(alice, 'cat', 'bird')).rejects.toMatchObject(refusal);
  await replace(alice, 'dog', 'fish');
  await expect(replace(bob, 'cat', 'horse')).rejects.toMatchObject(refusal);
  pair.resume();
  expectBoth('fish');

  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  expectBoth('dog');
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  expectBoth('fish');
});

interface Peer {
  editor: ReturnType<typeof createDocxEditor>;
  runtime: ReturnType<typeof DocxEditor.createBrowser>;
  session: Awaited<ReturnType<typeof harness.pair>>['alice']['room']['session'];
}
