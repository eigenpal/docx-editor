/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A nested table (`w:tbl`, CT_Tbl, ECMA-376 Part 1 §17.4.37) with header rows (`w:tblHeader`,
// CT_OnOff, §17.4.49) breaks between its rows at the page end, and its header rows do not repeat.
// From compatibility mode 15 on (`w:compatSetting`, CT_CompatSetting, §17.15.3.4), the table moves
// when only its header rows, or only some of them, fit. These rules change local layout only, so
// two editors must place the same rows on each page.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import {
  caretAt,
  type BlockFragmentRecord,
  type TableRowFragmentRecord,
} from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('nested-header-rows', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const paragraph = (text: string) =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
  `${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
const row = (content: string, properties = '') =>
  `<w:tr><w:trPr>${properties}</w:trPr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr>`;
const table = (rows: string) =>
  '<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar>' +
  ['top', 'left', 'bottom', 'right'].map((side) => `<w:${side} w:w="0" w:type="dxa"/>`).join('') +
  `</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`;

/** A page of six 12pt lines: three paragraphs, then a nested table with two header rows. */
const documentOf = (mode: number) => {
  const nested = table(
    [0, 1, 2, 3].map((i) => row(paragraph(`Row${i}`), i < 2 ? '<w:tblHeader/>' : '')).join('')
  );
  return zipDocument(
    ['Lead0', 'Lead1', 'Lead2'].map(paragraph).join('') +
      table(row(nested + paragraph(''))) +
      paragraph('End') +
      '<w:sectPr><w:pgSz w:w="12240" w:h="2880"/><w:pgMar w:top="720" w:bottom="720" ' +
      'w:left="1440" w:right="1440" w:header="0" w:footer="0"/></w:sectPr>',
    {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
      extraXml: {
        'word/settings.xml':
          `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
          `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`,
      },
    }
  );
};

test.each([15, 14])('two editors break a nested header table alike in mode %i', async (mode) => {
  const peers = await harness.pair(documentOf(mode));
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
  const linesIn = (block: BlockFragmentRecord): { id: string; text: string; box: object }[] =>
    block.kind === 'paragraph'
      ? block.lines.map((line) => ({
          id: block.paragraphId,
          text: line.spans.map((span) => span.text).join(''),
          box: line.box,
        }))
      : block.rows.flatMap((r) => r.cells.flatMap((cell) => cell.blocks.flatMap(linesIn)));
  const lines = (editor: Editor) =>
    editor.surface!.layout().pages.map((page) => page.fragments.flatMap(linesIn));
  /** Text and geometry on each page. A reopened copy has its own paragraph ids. */
  const placed = (editor: Editor) =>
    lines(editor).map((page) => page.map(({ text, box }) => ({ text, box })));
  const nestedRows = (editor: Editor): TableRowFragmentRecord[][] =>
    editor
      .surface!.layout()
      .pages.map((page) =>
        page.fragments.flatMap((outer) =>
          outer.kind === 'table'
            ? outer.rows.flatMap((r) =>
                r.cells.flatMap((cell) =>
                  cell.blocks.flatMap((block) => (block.kind === 'table' ? [...block.rows] : []))
                )
              )
            : []
        )
      );
  /** The nested rows on each page. Each row shows once, and no header row repeats. */
  const breaks = (editor: Editor) => {
    const rows = nestedRows(editor);
    expect(rows.flat().some((r) => r.isHeaderRepeat)).toBe(false);
    return rows.map((page) => page.map((r) => r.rowIndex));
  };
  /** Both editors and a reopened copy agree on the pages. */
  const converge = async (expected: number[][]) => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(placed(bob)).toEqual(placed(alice));
    const cold = createDocxEditor({
      container: document.createElement('div'),
      document: await alice.save(),
    });
    editors.push(cold);
    expect(placed(cold)).toEqual(placed(alice));
    for (const editor of [alice, bob, cold]) expect(breaks(editor)).toEqual(expected);
  };
  const select = (editor: Editor, text: string, from: number, to = from) => {
    const paragraphId = lines(editor)
      .flat()
      .find((line) => line.text.startsWith(text))!.id;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: from },
      head: { paragraphId, offset: to },
    });
  };
  /** Bob places the remote caret of Alice where Alice sees it. */
  const checkRemoteCaret = () => {
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
      'test'
    );
    const { nodeId, offset } = peers.bob.room.session.remoteSelections()[0]!.head;
    const local = caretAt(alice.surface!.layout(), alice.surface!.state().selection.head);
    expect(local).toBeTruthy();
    expect(caretAt(bob.surface!.layout(), { paragraphId: nodeId, offset })).toEqual(local);
  };

  await converge([[0, 1, 2], [3]]);

  // Alice adds a line above the table while Bob types in a header row.
  peers.pause();
  select(alice, 'Lead0', 2);
  expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
  select(bob, 'Row1', 4);
  expect(bob.exec({ type: 'insertText', text: ' end' }).ok).toBe(true);
  sync();
  peers.resume();
  // Page 1 now has room for the two header rows only. From mode 15 on, header rows keep with
  // the row after them, so the whole table moves. Mode 14 breaks after the header rows.
  const pushed: number[][] =
    mode === 15
      ? [[], [0, 1, 2, 3]]
      : [
          [0, 1],
          [2, 3],
        ];
  await converge(pushed);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge([[0, 1, 2], [3]]);
  expect(alice.findMatches('Row1 end')).toHaveLength(1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge(pushed);

  // Bob deletes the text of the first header row while Alice types in it.
  peers.pause();
  select(alice, 'Row0', 4);
  expect(alice.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
  select(bob, 'Row0', 0, 4);
  expect(bob.exec({ type: 'deleteText' }).ok).toBe(true);
  sync();
  peers.resume();
  await converge(pushed);
  expect(alice.findMatches('Row0')).toHaveLength(0);
  expect(alice.findMatches('!')).toHaveLength(1);
  checkRemoteCaret();

  // The remote caret also matches in a row on the next page.
  select(alice, 'Row3', 2);
  checkRemoteCaret();

  // A fifth line above the table leaves room for one of the two header rows. From mode 15 on,
  // the whole table still moves. Mode 14 breaks between the header rows.
  const oneHeader: number[][] = mode === 15 ? [[], [0, 1, 2, 3]] : [[0], [1, 2, 3]];
  select(alice, 'Lead1', 2);
  // Undo the split independently of the concurrent edits in the first header.
  const split = alice.beginHistoryGroup();
  try {
    expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
  } finally {
    split.end();
  }
  await converge(oneHeader);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge(pushed);
  expect(bob.findMatches('Lead1')).toHaveLength(1);
  expect(bob.findMatches('!')).toHaveLength(1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge(oneHeader);
  expect(bob.findMatches('Lead1')).toHaveLength(0);
  expect(bob.findMatches('Row1 end')).toHaveLength(1);
  select(alice, 'Row1', 2);
  checkRemoteCaret();
});
