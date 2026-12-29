/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// With balanced single-byte and double-byte widths (`w:balanceSingleByteDoubleByteWidth`,
// CT_OnOff, ECMA-376 Part 1 §17.15.3.3) before compatibility mode 15, a justified line (`w:jc`,
// CT_Jc, §17.3.1.13) stretches the spaces between East Asian characters as characters. The steps
// stay derived layout: two peers converge through concurrent edits, history, and save.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, selectionRects } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('balanced-space-justify-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// Every 11 pt ideograph is 6 pt on the 87 pt measure, and a balanced space takes half the font
// size, 5.5 pt.
const MEASURE = 87;
const advanceOf = (character: string) => (character === ' ' ? 5.5 : 6);
const TEXT = '东山  水南北林春夏秋冬天河白云';
const BODY =
  '<w:p><w:pPr><w:jc w:val="both"/></w:pPr>' +
  '<w:r><w:rPr><w:sz w:val="22"/><w:lang w:eastAsia="zh-CN"/></w:rPr>' +
  `<w:t xml:space="preserve">${TEXT}</w:t></w:r></w:p>` +
  '<w:sectPr><w:pgSz w:w="2940" w:h="10000"/>' +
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
      '<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="14"/></w:compat></w:settings>',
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
const lineText = (line: Line) => line.spans.map((span) => span.text).join('');
function positions(editor: Editor) {
  return paragraphLines(editor).map((line) =>
    line.spans.map((span) => ({
      text: span.text,
      x: span.box.x,
      width: span.box.width,
    }))
  );
}
function select(editor: Editor, from: number, to = from) {
  const paragraphId = editor.surface!.session.paragraphIds()[0]!;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
}

test('balanced spaces stretch as characters through concurrent edits, history, and save', async () => {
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
  /** Both peers hold these two lines, and the first one opens one equal step per boundary. */
  const converged = (first: string, last: string) => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    const a = alice.surface!.session.currentPackage(),
      b = bob.surface!.session.currentPackage();
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
    expect(paragraphLines(alice).map(lineText)).toEqual([first, last]);
    expect(positions(alice)).toEqual(positions(bob));
    const { spans } = paragraphLines(alice)[0]!;
    expect(spans.map((span) => span.text)).toEqual([...first]);
    const natural = [...first].reduce((sum, character) => sum + advanceOf(character), 0);
    const step = (MEASURE - natural) / (first.length - 1);
    let x = spans[0]!.box.x;
    for (const span of spans) {
      expect(span.box.x).toBeCloseTo(x, 6);
      x += advanceOf(span.text) + step;
    }
  };
  /** A remote selection that ends between two spaces has the same geometry for both peers. */
  const remoteGeometry = () => {
    select(alice, 1, 3);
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
    expect([remote.anchor.offset, remote.head.offset]).toEqual([1, 3]);
    const { spans } = paragraphLines(bob)[0]!;
    const caretX = (offset: number) =>
      caretAt(bob.surface!.layout(), { ...remote.head, offset })!.x;
    expect(caretX(3) - caretX(0)).toBeCloseTo(spans[3]!.box.x - spans[0]!.box.x, 6);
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
  converged('东山  水南北林春夏秋冬天河', '白云');
  const before = positions(alice);
  remoteGeometry();
  peers.pause();
  // Alice deletes an ideograph after the spaces while Bob types a space between them offline.
  select(alice, 5, 6);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, 3);
  expect(bob.exec({ type: 'insertText', text: ' ' }).ok).toBe(true);
  peers.alice.room.session.flushPendingJournals();
  peers.bob.room.session.flushPendingJournals();
  peers.resume();
  converged('东山   水北林春夏秋冬天河', '白云');
  remoteGeometry();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged('东山   水南北林春夏秋冬天', '河白云');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged('东山   水北林春夏秋冬天河', '白云');
  const reopened = createDocxEditor({
    container: document.createElement('div'),
    document: await alice.save(),
  });
  editors.push(reopened);
  expect(positions(reopened)).toEqual(positions(alice));
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged('东山  水南北林春夏秋冬天河', '白云');
  expect(positions(alice)).toEqual(before);
});
