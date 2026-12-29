/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `w:textAlignment="center"` (CT_TextAlignment, ECMA-376 Part 1, 17.3.1.39) centers text in a
// line of exact height (`w:spacing`, CT_Spacing, 17.3.1.33; ST_LineSpacingRule, 17.18.48). The
// move is local layout: both editors must derive it, and the document must not store it.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { serializeOoxmlPart, writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('exact-line-text-alignment-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const EXACT_PT = 36;
const documentBytes = () =>
  zipDocument(
    `<w:p><w:pPr><w:spacing w:line="${EXACT_PT * 20}" w:lineRule="exact"/>` +
      '<w:textAlignment w:val="center"/></w:pPr><w:r><w:t>AB</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>Tail</w:t></w:r></w:p>'
  );

/** The first line of the centered paragraph, without source addresses. */
function lineOf(editor: Editor) {
  const block = editor.surface!.layout().pages[0]!.fragments[0]!;
  if (block.kind !== 'paragraph') throw Error('Missing centered paragraph');
  const line = block.lines[0]!;
  return {
    paragraphId: block.paragraphId,
    text: line.spans.map((span) => span.text).join(''),
    rises: [...new Set(line.spans.map((span) => span.style.baselineShiftPt))],
    height: line.box.height,
    baseline: line.baseline,
  };
}

test('centered text in an exact line converges through typing, history, and deletion', async () => {
  const peers = await harness.pair(documentBytes());
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: document.createElement('div'),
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
  const { paragraphId } = lineOf(alice);
  const select = (editor: Editor, offset: number, head = offset) =>
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset: head },
    });
  const converge = (text: string) => {
    flush();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    // The document keeps the alignment and never the derived position.
    const xml = serializeOoxmlPart(left.parts.get('/word/document.xml')!);
    expect(xml).toContain('<w:textAlignment w:val="center"/>');
    expect(xml).not.toContain('w:position');

    const line = lineOf(alice);
    expect(lineOf(bob)).toEqual(line);
    expect(line.text).toBe(text);
    expect(line.height).toBeCloseTo(EXACT_PT, 5);
    // The text sits above the exact line's own baseline.
    expect(line.rises).toHaveLength(1);
    expect(line.rises[0]).toBeGreaterThan(1);
    for (const offset of [0, 1])
      expect(caretAt(bob.surface!.layout(), { paragraphId, offset })).toEqual(
        caretAt(alice.surface!.layout(), { paragraphId, offset })
      );

    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: writeOoxmlPackage(left),
    });
    try {
      expect({ ...lineOf(reopened), paragraphId }).toEqual(line);
    } finally {
      reopened.destroy();
    }
  };
  converge('AB');

  select(alice, 2);
  alice.surface!.type('C');
  converge('ABC');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge('AB');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge('ABC');

  // One participant deletes text while the other types in the same line.
  peers.pause();
  select(alice, 0, 1);
  alice.surface!.deleteBackward();
  select(bob, 3);
  bob.surface!.type('Z');
  flush();
  peers.resume();
  converge('BCZ');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge('ABCZ');
});
