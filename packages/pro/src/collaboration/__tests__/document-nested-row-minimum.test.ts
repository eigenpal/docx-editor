/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A row of a nested table with a minimum height (`w:trHeight`, CT_Height, ECMA-376 Part 1
// §17.4.80, ST_HeightRule `atLeast`, §17.18.37) starts only where the minimum fits. Before
// compatibility mode 15 (`w:compatSetting`, CT_CompatSetting, §17.15.3.4), a row that opens its
// cell starts where one line fits. The rules change local layout only, so two editors must place
// the same lines on each page.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, type BlockFragmentRecord } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('nested-row-minimum', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const p = (text: string) =>
  '<w:p><w:pPr><w:widowControl w:val="0"/>' +
  '<w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;
const many = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => p(`${prefix}${i}`)).join('');
const table = (content: string, properties = '') =>
  `<w:tbl><w:tblPr><w:tblW w:w="3000" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
  '<w:tblCellMar>' +
  ['top', 'left', 'bottom', 'right'].map((side) => `<w:${side} w:w="0" w:type="dxa"/>`).join('') +
  '</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr><w:trPr>${properties}</w:trPr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>` +
  `${content}</w:tc></w:tr></w:tbl>`;

/** Twelve 12pt lines a page: seven lines, then a nested row of four lines, at least 54pt high. */
const documentOf = (mode: number) =>
  zipDocument(
    many('P', 7) +
      table(table(many('T', 4), '<w:trHeight w:val="1080" w:hRule="atLeast"/>') + many('U', 2)) +
      p('End') +
      '<w:sectPr><w:pgSz w:w="12240" w:h="4320"/><w:pgMar w:top="720" w:bottom="720" ' +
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

const linesIn = (block: BlockFragmentRecord): { id: string; text: string; box: object }[] =>
  block.kind === 'paragraph'
    ? block.lines.map((line) => ({
        id: block.paragraphId,
        text: line.spans.map((span) => span.text).join(''),
        box: line.box,
      }))
    : block.rows.flatMap((row) => row.cells.flatMap((cell) => cell.blocks.flatMap(linesIn)));
const lines = (editor: Editor) =>
  editor.surface!.layout().pages.map((page) => page.fragments.flatMap(linesIn));
/** Text and geometry on each page. A reopened copy has its own paragraph ids. */
const placed = (editor: Editor) =>
  lines(editor).map((page) => page.map(({ text, box }) => ({ text, box })));
/** The page of each line of the nested row. */
const nestedPages = (editor: Editor) =>
  lines(editor).flatMap((page, index) =>
    page.filter(({ text }) => text.startsWith('T')).map(() => index)
  );
const select = (editor: Editor, text: string, offset: number) => {
  const paragraphId = lines(editor)
    .flat()
    .find((line) => line.text.startsWith(text))!.id;
  const at = { paragraphId, offset };
  editor.surface!.setSelection({ anchor: at, head: at });
};

// With 48pt left, the 54pt minimum moves the row in mode 15. In mode 14, four lines stay.
test.each([
  [15, [1, 1, 1, 1, 1]],
  [14, [0, 0, 0, 0, 1]],
])('two editors break a nested row with a minimum height alike in mode %i', async (mode, after) => {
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
  /** Both editors and a reopened copy show the nested row lines on the pages `expected`. */
  const converge = async (expected: number[]) => {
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
    for (const editor of [alice, bob, cold]) expect(nestedPages(editor)).toEqual(expected);
  };

  await converge([0, 0, 0, 0]);

  // Alice adds a line above the table while Bob splits a line in the nested row.
  peers.pause();
  select(alice, 'P0', 2);
  expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
  select(bob, 'T3', 2);
  expect(bob.exec({ type: 'splitParagraph' }).ok).toBe(true);
  expect(bob.exec({ type: 'insertText', text: 'T4' }).ok).toBe(true);
  sync();
  peers.resume();
  await converge(after);

  // Five lines fit again after the undo, and the redo restores the break.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge([0, 0, 0, 0, 0]);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge(after);

  // Bob places the remote caret of Alice in the line on the next page where Alice sees it.
  select(alice, 'T4', 1);
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const { nodeId, offset } = peers.bob.room.session.remoteSelections()[0]!.head;
  const local = caretAt(alice.surface!.layout(), alice.surface!.state().selection.head);
  expect(local).toBeTruthy();
  expect(caretAt(bob.surface!.layout(), { paragraphId: nodeId, offset })).toEqual(local);
});
