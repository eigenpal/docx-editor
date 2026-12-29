/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The final empty paragraph (w:p, CT_P, ECMA-376 Part 1 §17.3.1.22) of a cell (w:tc, CT_Tc,
// §17.4.65) adds no AutoFit width (w:tblLayout, CT_TblLayoutType, §17.4.52), also with a list
// (w:numPr, CT_NumPr, §17.3.1.19). Text in it adds the list indent (w:ind, CT_Ind, §17.3.1.12).
// Two editors must agree as the paragraph gains and loses its text.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('empty-numbered-cell-width', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const ITEM = '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:p>';
const TEXT = '<w:p><w:r><w:t>Text</w:t></w:r></w:p>';
const row = (first: string) => `<w:tr><w:tc>${first}</w:tc><w:tc>${TEXT}</w:tc></w:tr>`;
const BODY =
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblCellMar>' +
  '<w:left w:w="43" w:type="dxa"/><w:right w:w="43" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="419"/><w:gridCol w:w="8941"/></w:tblGrid>' +
  `${row(ITEM)}${row(ITEM)}${row('<w:p/>')}</w:tbl><w:p/><w:sectPr/>`;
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

/** Cell boxes, list markers, and text of the table. */
function shownBy(editor: Editor) {
  const table = editor
    .surface!.layout()
    .pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
  if (table?.kind !== 'table') throw new Error('Missing table');
  return table.rows.map((placed) =>
    placed.cells.map((cell) => ({
      box: cell.box,
      blocks: cell.blocks.map((block) =>
        block.kind === 'paragraph'
          ? [
              block.marker?.text,
              block.lines.map((line) => line.spans.map((span) => span.text).join('')),
            ]
          : block.kind
      ),
    }))
  );
}

test('two editors size the column of an empty numbered cell alike through edits and history', async () => {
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
  /** Selects in the first cell of `row`, which holds paragraph `row * 2`. */
  const place = (editor: Editor, row: number, from: number, to = from) => {
    const paragraphId = editor.surface!.session.paragraphIds()[row * 2]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: from },
      head: { paragraphId, offset: to },
    });
  };
  const expectRemoteCaret = () => {
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'test'
    );
    const remote = peers.bob.room.session.remoteSelections()[0]!.head;
    const caret = caretAt(bob.surface!.layout(), {
      paragraphId: remote.nodeId,
      offset: remote.offset,
    });
    expect(caret).toBeTruthy();
    expect(caret).toEqual(caretAt(alice.surface!.layout(), alice.surface!.state().selection.head));
  };
  const widthOf = (shown: ReturnType<typeof shownBy>) => shown[0]![0]!.box.width;
  const markersOf = (shown: ReturnType<typeof shownBy>) =>
    shown.map((cells) => cells[0]!.blocks[0]![0]);

  // Only the cell margins remain, and both empty items keep their numbers.
  const opened = converged();
  expect(widthOf(opened)).toBeCloseTo(4.3, 6);
  expect(markersOf(opened)).toEqual(['1.', '2.', undefined]);
  place(alice, 0, 0);
  expectRemoteCaret();

  // Text brings the 36 pt list indent back.
  alice.surface!.type('X');
  const typed = converged();
  expect(widthOf(typed)).toBeGreaterThan(36 + 4.3);
  expect(markersOf(typed)).toEqual(['1.', '2.', undefined]);
  expectRemoteCaret();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged()).toEqual(opened);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(converged()).toEqual(typed);

  // Offline, one editor empties the item while the other types in it. The new text stays.
  place(alice, 0, 0, 1);
  place(bob, 0, 1);
  peers.pause();
  alice.surface!.deleteBackward();
  bob.surface!.type('Y');
  sync();
  peers.resume();
  const kept = converged();
  expect(kept[0]![0]!.blocks[0]![1]).toEqual(['Y']);
  expect(widthOf(kept)).toBeGreaterThan(36 + 4.3);

  // Offline, one editor empties the first item while the other fills the second one.
  place(alice, 0, 0, 1);
  place(bob, 1, 0);
  peers.pause();
  alice.surface!.deleteBackward();
  bob.surface!.type('Z');
  sync();
  peers.resume();
  expect(widthOf(converged())).toBeGreaterThan(36 + 4.3);
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  expect(converged()).toEqual(opened);
});
