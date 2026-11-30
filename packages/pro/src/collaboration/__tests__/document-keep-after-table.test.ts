/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { mountRemoteEditor, unmountRemoteEditors } from './review-rail-remote-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('keep-after-table', { offlineEditing: true });
afterEach(() => {
  unmountRemoteEditors();
  harness.cleanup();
});

const para = (text: string, keep = true) =>
  `<w:p><w:pPr>${keep ? '<w:keepNext/>' : ''}` +
  '<w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/>' +
  `</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const bytes = zipDocument(
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>' +
    para('Cell') +
    '</w:tc></w:tr></w:tbl>' +
    Array.from({ length: 12 }, (_, i) => para(`Item ${i + 1}`)).join('') +
    para('Tail', false) +
    '<w:sectPr><w:pgSz w:w="7000" w:h="4200"/>' +
    '<w:pgMar w:top="400" w:bottom="400" w:left="400" w:right="400"/></w:sectPr>'
);

function firstBodyCaret(editor: DocxEditorInstance) {
  const id = editor.findMatches('Item 1')[0]!.blockId;
  return caretAt(editor.surface!.layout(), { paragraphId: id, offset: 0 })!;
}

test('the first paragraph stays with its table after concurrent edits, undo, redo, and reopen', async () => {
  const peers = await harness.pair(bytes);
  peers.alice.detach();
  peers.bob.detach();
  const alice = mountRemoteEditor(peers.alice);
  const bob = mountRemoteEditor(peers.bob);

  function check() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
    const cold = createDocxEditor({
      container: document.createElement('div'),
      document: alice.surface!.session.save(),
    });
    try {
      const at = firstBodyCaret(alice);
      expect(at.pageIndex).toBe(0);
      for (const editor of [alice, bob, cold]) {
        expect(editor.surface!.layout().pages).toHaveLength(2);
        expect(firstBodyCaret(editor)).toMatchObject({ pageIndex: 0, x: at.x, y: at.y });
      }
    } finally {
      cold.destroy();
    }
  }
  check();
  const select = (editor: DocxEditorInstance, from: number, to: number) => {
    const paragraphId = editor.findMatches('Cell')[0]!.blockId;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: from },
      head: { paragraphId, offset: to },
    });
  };
  select(alice, 0, 1);
  select(bob, 4, 4);
  peers.pause();
  expect(alice.surface!.deleteSelection()).toBe(true);
  bob.surface!.type(' edit');
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  peers.resume();
  check();
  expect(alice.findMatches('ell edit')).toHaveLength(1);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  check();
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  check();

  const paragraphId = alice.findMatches('Item 1')[0]!.blockId;
  alice.surface!.setSelection({
    anchor: { paragraphId, offset: 0 },
    head: { paragraphId, offset: 1 },
  });
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const selection = peers.bob.room.session.remoteSelections()[0]!;
  expect(selection.head.nodeId).toBe(bob.findMatches('Item 1')[0]!.blockId);
  for (const edge of [selection.anchor, selection.head]) {
    expect(
      caretAt(bob.surface!.layout(), { paragraphId: edge.nodeId, offset: edge.offset })!.pageIndex
    ).toBe(0);
  }
});
