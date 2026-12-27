/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A participant's cursor stands in an AutoFit table (w:tblLayout, CT_TblLayoutType, ECMA-376
// Part 1 §17.4.52) while the other editor changes the indent of the list in it (w:ind, CT_Ind,
// §17.3.1.12). The columns move, and the cursor must stay at its character.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, W, zipDocument } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('list-indent-remote-cursor', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const paragraph = (text: string) => `<w:p>${run(text)}</w:p>`;
const item = (text: string) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${run(text)}</w:p>`;
const table = (rows: readonly (readonly string[])[]) =>
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="900"/><w:gridCol w:w="900"/></w:tblGrid>' +
  `${rows.map((cells) => `<w:tr>${cells.map((content) => `<w:tc>${content}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
const BODY = [
  table([
    [item('First'), paragraph('Alpha')],
    [item('Second'), paragraph('Beta')],
  ]),
  paragraph('Between'),
  table([[`${table([[item('Inner'), paragraph('Gamma')]])}<w:p/>`, paragraph('Delta')]]),
  '<w:p/><w:sectPr/>',
].join('');
const OFFICE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const NUMBERING = {
  overrides: `<Override PartName="/word/numbering.xml" ContentType="${OFFICE}.numbering+xml"/>`,
  documentRels:
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Target="numbering.xml" ' +
    'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering"/>' +
    '</Relationships>',
  extraXml: {
    'word/numbering.xml':
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">` +
      '<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>' +
      '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
      '<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>',
  },
};

const caretOf = (editor: Editor, paragraphId: string, offset: number) => {
  const caret = caretAt(editor.surface!.layout(), { paragraphId, offset });
  if (!caret) throw new Error('No caret');
  return { page: caret.pageIndex, x: caret.x, y: caret.y, height: caret.height };
};

// Paragraph order: First, Alpha, Second, Beta, Between, Inner, Gamma, ...
test.each([
  ['the list column', 0, 'First'],
  ['the column beside the list', 1, 'Alpha'],
  ['the column beside a nested list', 6, 'Gamma'],
])(
  'a remote cursor in %s follows its text when the list indent changes',
  async (_name, at, word) => {
    const peers = await harness.pair(zipDocument(BODY, NUMBERING));
    const containers: HTMLElement[] = [];
    const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
      peer.detach();
      const container = document.createElement('div');
      containers.push(container);
      const editor = createDocxEditor({
        container,
        document: peer.room.document,
        modules: [collaborationModule({ session: peer.room.session })],
      });
      editors.push(editor);
      return editor;
    }) as [Editor, Editor];
    const sync = () => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
    };
    const point = {
      paragraphId: bob.surface!.session.paragraphIds()[at]!,
      offset: word.length,
    };
    bob.surface!.setSelection({ anchor: point, head: point });
    applyAwarenessUpdate(
      peers.alice.awareness,
      encodeAwarenessUpdate(peers.bob.awareness, [peers.bob.ydoc.clientID]),
      'test'
    );
    // Alice sees Bob's cursor where a fresh open of the same document puts that character.
    let pageOffset: number | undefined;
    const check = () => {
      sync();
      const remote = peers.alice.room.session.remoteSelections()[0]!;
      expect(remote.head.nodeId).toBe(alice.surface!.session.paragraphIds()[at]!);
      expect(remote.head.offset).toBe(word.length);
      const reopened = createDocxEditor({
        container: document.createElement('div'),
        document: writeOoxmlPackage(alice.surface!.session.currentPackage()),
      });
      editors.push(reopened);
      const fresh = caretOf(reopened, reopened.surface!.session.paragraphIds()[at]!, word.length);
      const seen = caretOf(alice, remote.head.nodeId, remote.head.offset);
      expect(seen).toEqual(fresh);
      expect(caretOf(bob, point.paragraphId, point.offset)).toEqual(fresh);
      // The painted cursor moves with it. Its distance from the computed place is the page offset.
      const painted = containers[0]!.querySelector<HTMLElement>('.docx-remote-caret');
      if (!painted) throw new Error('No painted cursor');
      const offset = Number.parseFloat(painted.style.left) - (seen.x * 96) / 72;
      pageOffset ??= offset;
      expect(offset).toBeCloseTo(pageOffset, 2);
      return seen;
    };

    const before = check();
    const runtime = DocxEditor.createBrowser(alice);
    await runtime.run(async (context) => {
      const lists = context.document.body.lists;
      lists.load('items');
      await context.sync();
      lists.items[0]!.setLevelIndents(0, 144, -18);
      await context.sync();
    });
    const after = check();
    expect(after.x).toBeGreaterThan(before.x);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect(check()).toEqual(before);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expect(check()).toEqual(after);

    // Bob's next key goes to the cursor, not to the position that it had before the columns moved.
    bob.surface!.type('X');
    sync();
    expect(alice.findMatches(`${word}X`)).toHaveLength(1);
    runtime.dispose();
  }
);
