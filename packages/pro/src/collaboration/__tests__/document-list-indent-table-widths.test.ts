/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `List.setLevelIndents` writes the level of a numbering instance (w:lvlOverride, CT_NumLvl,
// ECMA-376 Part 1 §17.9.8) and no paragraph. Two editors must then give an AutoFit table that
// holds the list the columns that a fresh open gives it.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { BlockFragmentRecord } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { DocxEditor } from '@docx-editor.dev/editor-api/browser';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('list-indent-table-widths', { offlineEditing: true });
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

const boxes = (blocks: readonly BlockFragmentRecord[]): unknown[] =>
  blocks.map((block) =>
    block.kind === 'paragraph'
      ? block.lines.map((line) => [line.box, line.spans.map((span) => span.text).join('')])
      : block.rows.map((row) => [row.box, row.cells.map((c) => [c.box, boxes(c.blocks)])])
  );
const shownBy = (editor: Editor) =>
  editor.surface!.layout().pages.map((page) => boxes(page.fragments));

test('two editors size table columns for a changed list indent, its history, and conflicts', async () => {
  const peers = await harness.pair(zipDocument(BODY, NUMBERING));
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
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const converged = () => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: writeOoxmlPackage(left),
    });
    editors.push(reopened);
    const shown = shownBy(reopened);
    expect(shownBy(alice)).toEqual(shown);
    expect(shownBy(bob)).toEqual(shown);
    return shown;
  };
  const runtime = DocxEditor.createBrowser(alice);
  const indent = (points: number) =>
    runtime.run(async (context) => {
      const lists = context.document.body.lists;
      lists.load('items');
      await context.sync();
      lists.items[0]!.setLevelIndents(0, points, -18);
      await context.sync();
    });
  const place = (editor: Editor, index: number, from: number, to = from) => {
    const paragraphId = editor.surface!.session.paragraphIds()[index]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: from },
      head: { paragraphId, offset: to },
    });
  };
  const apart = async (work: () => Promise<void>) => {
    peers.pause();
    await work();
    sync();
    peers.resume();
    return converged();
  };

  const opened = converged();
  await indent(144);
  const wide = converged();
  expect(wide).not.toEqual(opened);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged()).toEqual(opened);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(converged()).toEqual(wide);

  // One editor changes the indent while the other types in a list cell.
  await apart(async () => {
    await indent(72);
    place(bob, 0, 'First'.length);
    bob.surface!.type('Extraordinarily');
  });
  expect(alice.findMatches('Extraordinarily')).toHaveLength(1);

  // One editor changes the indent while the other deletes the text of a list cell.
  await apart(async () => {
    await indent(180);
    place(bob, 2, 0, 'Second'.length);
    bob.surface!.deleteBackward();
  });
  expect(alice.findMatches('Second')).toHaveLength(0);
  runtime.dispose();
});
