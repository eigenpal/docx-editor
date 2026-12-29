/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// With balanced single-byte and double-byte widths, authored character spacing counts twice
// after a full-width character and once after a Latin letter. The doubled value stays derived
// layout: two peers converge through concurrent edits, history, and save, and the saved run
// keeps its authored `w:spacing`. The automatic gaps of `w:autoSpaceDE` (CT_OnOff, ECMA-376
// Part 1 §17.3.1.2) add half of that authored value, never half of the doubled one.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, selectionRects } from '@docx-editor.dev/core/layout';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('balanced-character-tracking-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// Characters of 11 pt are 6 pt wide. Spacing of 0.5 pt adds 1 pt after `青` and 0.5 pt after `A`.
const TEXT = '青青青AB青青';
const BOUNDARY_GAP = 3;
const BODY =
  '<w:p><w:pPr><w:jc w:val="left"/></w:pPr>' +
  '<w:r><w:rPr><w:spacing w:val="10"/><w:sz w:val="22"/><w:lang w:eastAsia="zh-CN"/></w:rPr>' +
  `<w:t>${TEXT}</w:t></w:r></w:p>` +
  '<w:sectPr><w:pgSz w:w="2840" w:h="10000"/>' +
  '<w:pgMar w:top="600" w:bottom="600" w:left="600" w:right="600"/></w:sectPr>';
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const SOURCE = {
  overrides: `<Override PartName="/word/settings.xml" ContentType="${CT}.settings+xml"/>`,
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>' +
    '</Relationships>',
  extraXml: {
    'word/settings.xml':
      `<w:settings xmlns:w="${W}">` +
      '<w:compat><w:balanceSingleByteDoubleByteWidth/>' +
      '<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>',
  },
};
type Line = { spans: readonly { text: string; box: { x: number; width: number } }[] };
function paragraphLines(editor: Editor): Line[] {
  return editor
    .surface!.layout()
    .pages.flatMap((page) =>
      page.fragments.flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
    );
}
const textOf = (editor: Editor) =>
  paragraphLines(editor)
    .flatMap((line) => line.spans.map((span) => span.text))
    .join('');
function positions(editor: Editor) {
  return paragraphLines(editor).map((line) =>
    line.spans.map((span) => ({
      text: span.text,
      x: span.box.x,
      width: span.box.width,
    }))
  );
}
/** The distinct `w:spacing` values of the runs in the main document part. */
function serializedSpacing(pkg: Parameters<typeof packageFingerprint>[0]): string[] {
  const xml = serializeOoxmlPart(pkg.parts.get(pkg.mainDocumentPart)!);
  return [...new Set([...xml.matchAll(/<w:spacing w:val="([^"]*)"/g)].map((match) => match[1]!))];
}
function select(editor: Editor, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

test('doubled full-width spacing survives concurrent edits, history, and save', async () => {
  const peers = await harness.pair(zipDocument(BODY, SOURCE));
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
  const converged = (text: string) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const a = alice.surface!.session.currentPackage(),
      b = bob.surface!.session.currentPackage();
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
    expect([textOf(alice), textOf(bob)]).toEqual([text, text]);
    expect(positions(alice)).toEqual(positions(bob));
    for (const line of paragraphLines(alice))
      for (const span of line.spans)
        expect(span.box.width).toBeCloseTo(
          [...span.text].reduce((sum, character) => sum + (character > '\u2e80' ? 7 : 6.5), 0),
          6
        );
    // Half of a 5.5 pt balanced space and half of 0.5 pt of spacing, at each script change.
    for (const line of paragraphLines(alice))
      for (const [index, span] of line.spans.slice(1).entries()) {
        const previous = line.spans[index]!;
        const changes = previous.text.at(-1)! > '\u2e80' !== span.text[0]! > '\u2e80';
        const gap = span.box.x - previous.box.x - previous.box.width;
        expect(gap).toBeCloseTo(changes ? BOUNDARY_GAP : 0, 6);
      }
    // The derived value never reaches the document.
    expect(serializedSpacing(a)).toEqual(['10']);
  };
  const remoteGeometry = () => {
    select(alice, 1, 4);
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'test'
    );
    const range = peers.bob.room.session.remoteSelections()[0]!;
    const remote = {
      anchor: { paragraphId: range.anchor.nodeId, offset: range.anchor.offset },
      head: { paragraphId: range.head.nodeId, offset: range.head.offset },
    };
    expect([remote.anchor.offset, remote.head.offset]).toEqual([1, 4]);
    expect(caretAt(bob.surface!.layout(), remote.head)).toEqual(
      caretAt(alice.surface!.layout(), alice.surface!.state().selection.head)
    );
    expect(
      selectionRects(bob.surface!.layout(), remote, bob.surface!.session.paragraphIds())
    ).toEqual(
      selectionRects(
        alice.surface!.layout(),
        alice.surface!.state().selection,
        alice.surface!.session.paragraphIds()
      )
    );
  };
  converged(TEXT);
  const before = positions(alice);
  remoteGeometry();
  peers.pause();
  // Alice deletes the Latin letters while Bob types between them offline.
  select(alice, 3, 5);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, 4);
  expect(bob.exec({ type: 'insertText', text: '春' }).ok).toBe(true);
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  peers.resume();
  converged('青青青春青青');
  remoteGeometry();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged('青青青A春B青青');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged('青青青春青青');
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged(TEXT);
  expect(positions(alice)).toEqual(before);
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: await alice.save(),
  });
  editors.push(reopened);
  expect(positions(reopened)).toEqual(positions(alice));
});
