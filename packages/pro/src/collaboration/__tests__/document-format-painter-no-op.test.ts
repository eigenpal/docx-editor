/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A format painter paint that changes nothing sends no update to a peer and records no undo
// step, so collaborative undo still takes back the last paint that changed the document.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor, type DocxEditorInstance } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { mainPart, packageFingerprint } from './document-support.ts';

const harness = createPeerHarness('format-painter-no-op', { offlineEditing: true });
const editors: DocxEditorInstance[] = [],
  containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function mount(peer: Peer, author: string) {
  peer.detach();
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({
    container,
    document: peer.room.document,
    author,
    modules: [reviewModule(), collaborationModule({ session: peer.room.session })],
  });
  editors.push(editor);
  return editor.surface!;
}

test('a paint that changes nothing sends no update and leaves undo with the last paint', async () => {
  const body =
    '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Bold</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t xml:space="preserve">plain text</w:t></w:r></w:p>' +
    '<w:p/><w:sectPr/>';
  const pair = await harness.pair(zipDocument(body));
  const alice = mount(pair.alice, 'Alice');
  const bob = mount(pair.bob, 'Bob');
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const ids = alice.session.paragraphIds();
  const caret = (paragraph: number, offset: number) => {
    const paragraphId = ids[paragraph]!;
    alice.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
  };

  alice.setSelection({
    anchor: { paragraphId: ids[0]!, offset: 0 },
    head: { paragraphId: ids[0]!, offset: 4 },
  });
  alice.formatPainter.press();
  caret(1, 1);
  expect(alice.formatPainter.apply()).toBe('painted');
  flush();
  const painted = serializeOoxmlPart(mainPart(bob.session.currentPackage()));
  expect(painted).toContain('<w:b w:val="1"/>');

  let updates = 0;
  const count = () => {
    updates += 1;
  };
  pair.alice.ydoc.on('update', count);
  try {
    // The same paint again, then a click that only arms the caret of the empty paragraph.
    alice.formatPainter.press();
    caret(1, 1);
    expect(alice.formatPainter.apply()).toBe('painted');
    alice.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 0 },
      head: { paragraphId: ids[0]!, offset: 2 },
    });
    alice.formatPainter.press();
    caret(2, 0);
    expect(alice.formatPainter.apply()).toBe('armed');
    flush();
    expect(updates).toBe(0);
  } finally {
    pair.alice.ydoc.off('update', count);
  }

  // Bob edits after the empty paints; Alice's one undo still takes back her one real paint.
  const bobIds = bob.session.paragraphIds();
  bob.setSelection({
    anchor: { paragraphId: bobIds[0]!, offset: 4 },
    head: { paragraphId: bobIds[0]!, offset: 4 },
  });
  bob.type('!');
  flush();
  expect(alice.state().canUndo).toBe(true);
  alice.undo();
  flush();
  await new Promise((resolve) => setTimeout(resolve, 0));
  flush();
  const undone = serializeOoxmlPart(mainPart(bob.session.currentPackage()));
  expect(undone).toContain('Bold!');
  expect(undone).not.toContain('<w:b w:val="1"/>');
  expect(alice.state().canUndo).toBe(false);
  expect(packageFingerprint(alice.session.currentPackage())).toBe(
    packageFingerprint(bob.session.currentPackage())
  );
});
