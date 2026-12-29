/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A character border (`w:bdr`, CT_Border, ECMA-376 Part 1 §17.3.2.4) around only spaces at the
// paragraph end draws nothing and takes no room. Whether it draws depends on text either peer
// can add or delete, so both editors must derive the same geometry from the shared document.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, runBorderStrokesForLine } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('terminal-blank-border-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const SPACING =
  '<w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>';
const BORDER = '<w:rPr><w:bdr w:val="single" w:sz="8" w:space="0" w:color="auto"/></w:rPr>';
const BODY =
  `<w:p>${SPACING}<w:r><w:t>Label:</w:t></w:r>` +
  `<w:r>${BORDER}<w:t xml:space="preserve">     </w:t></w:r></w:p>` +
  `<w:p>${SPACING}<w:r><w:t>Next</w:t></w:r></w:p>`;

function geometryOf(editor: Editor) {
  const layout = editor.surface!.layout();
  const [block, next] = layout.pages[0]!.fragments;
  if (block?.kind !== 'paragraph' || next?.kind !== 'paragraph') throw Error('Missing paragraph');
  const { paragraphId, lines } = block;
  const text = lines.flatMap((line) => line.spans.map((span) => span.text)).join('');
  return {
    paragraphId,
    text,
    strokes: lines.flatMap((line) => runBorderStrokesForLine(line).map((stroke) => stroke.box)),
    nextTop: next.box.y - block.box.y,
    carets: Array.from({ length: text.length + 1 }, (_, offset) => {
      const caret = caretAt(layout, { paragraphId, offset });
      if (!caret) throw Error('Missing caret');
      return [caret.x, caret.y, caret.height];
    }),
  };
}

test('a border around ending spaces converges through typing, history, and deletion', async () => {
  const peers = await harness.pair(zipDocument(BODY));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const { paragraphId, nextTop: plainHeight } = geometryOf(alice);
  const select = (editor: Editor, offset: number, head = offset) =>
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset: head },
    });
  /** Both peers and a reopened file show `text`, with or without the border box. */
  const converge = (text: string, boxed: boolean) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const placed = geometryOf(alice);
    expect(geometryOf(bob)).toEqual(placed);
    expect(placed.text).toBe(text);
    expect(placed.strokes).toHaveLength(boxed ? 4 : 0);
    // A 1pt border adds its width above and below the line.
    expect(placed.nextTop).toBeCloseTo(plainHeight + (boxed ? 2 : 0), 5);
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: alice.surface!.session.save(),
    });
    try {
      expect({ ...geometryOf(reopened), paragraphId }).toEqual(placed);
    } finally {
      reopened.destroy();
    }
  };
  converge('Label:     ', false);

  // Text typed after the spaces takes their border, so the box displays again.
  select(alice, 11);
  alice.surface!.type('x');
  converge('Label:     x', true);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge('Label:     ', false);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge('Label:     x', true);

  // One peer deletes that text while the other types a space inside the border.
  peers.pause();
  select(alice, 11, 12);
  alice.surface!.deleteBackward();
  select(bob, 9);
  bob.surface!.type(' ');
  flush();
  peers.resume();
  converge('Label:      ', false);

  // Both peers type at once: one before the spaces, one inside them.
  peers.pause();
  select(alice, 5);
  alice.surface!.type('s');
  select(bob, 10);
  bob.surface!.type(' ');
  flush();
  peers.resume();
  converge('Labels:       ', false);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converge('Labels:      ', false);
});
