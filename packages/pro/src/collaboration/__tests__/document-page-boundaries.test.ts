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
const harness = createPeerHarness('page-boundaries', { offlineEditing: true });
afterEach(() => {
  unmountRemoteEditors();
  harness.cleanup();
});

const para = (text: string, keep = true) =>
  `<w:p><w:pPr>${keep ? '<w:keepNext/>' : ''}` +
  '<w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/>' +
  `</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const section =
  '<w:sectPr><w:pgSz w:w="7000" w:h="4200"/>' +
  '<w:pgMar w:top="400" w:bottom="400" w:left="400" w:right="400"/></w:sectPr>';
const keptTable = zipDocument(
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>' +
    para('Cell') +
    '</w:tc></w:tr></w:tbl>' +
    Array.from({ length: 12 }, (_, i) => para(`Item ${i + 1}`)).join('') +
    para('Tail', false) +
    section
);
const standaloneBreak = zipDocument(
  para('Cell', false) +
    Array.from({ length: 10 }, (_, i) => para(`Line ${i + 1}`, false)).join('') +
    '<w:p><w:pPr><w:rPr><w:sz w:val="22"/></w:rPr></w:pPr>' +
    '<w:r><w:rPr><w:sz w:val="56"/></w:rPr><w:br w:type="page"/></w:r></w:p>' +
    para('After', false) +
    section
);

function targetCaret(editor: DocxEditorInstance, text: string) {
  const id = editor.findMatches(text)[0]!.blockId;
  return caretAt(editor.surface!.layout(), { paragraphId: id, offset: 0 })!;
}

async function verifyBoundary(bytes: Uint8Array, target: string, pageIndex: number) {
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
      const at = targetCaret(alice, target);
      expect(at.pageIndex).toBe(pageIndex);
      for (const editor of [alice, bob, cold]) {
        expect(editor.surface!.layout().pages).toHaveLength(2);
        expect(targetCaret(editor, target)).toMatchObject({ pageIndex, x: at.x, y: at.y });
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

  const paragraphId = alice.findMatches(target)[0]!.blockId;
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
  expect(selection.head.nodeId).toBe(bob.findMatches(target)[0]!.blockId);
  for (const edge of [selection.anchor, selection.head]) {
    expect(
      caretAt(bob.surface!.layout(), { paragraphId: edge.nodeId, offset: edge.offset })!.pageIndex
    ).toBe(pageIndex);
  }
}

test('the first paragraph stays with its table after concurrent edits, undo, redo, and reopen', () =>
  verifyBoundary(keptTable, 'Item 1', 0));

test('an oversized page break keeps its page after concurrent edits, undo, redo, and reopen', () =>
  verifyBoundary(standaloneBreak, 'After', 1));
