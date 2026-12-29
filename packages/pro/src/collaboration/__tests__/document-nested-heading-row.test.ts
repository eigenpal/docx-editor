/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A leading header row of a nested table (`w:tblHeader`, CT_OnOff, ECMA-376 Part 1 §17.4.49)
// moves whole to the next page, as a `w:cantSplit` row does (CT_OnOff, §17.4.6). From
// compatibility mode 15 on (`w:compatSetting`, CT_CompatSetting, §17.15.3.4), it also moves when
// no line of the row after it fits. The rules change local layout only, so two editors must
// place the same lines on each page.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, type BlockFragmentRecord } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('nested-heading-row', { offlineEditing: true });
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
const row = (content: string, properties = '') =>
  `<w:tr><w:trPr>${properties}</w:trPr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>` +
  `${content}</w:tc></w:tr>`;
const table = (rows: string, position = '') =>
  `<w:tbl><w:tblPr>${position}<w:tblW w:w="3000" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
  '<w:tblCellMar>' +
  ['top', 'left', 'bottom', 'right'].map((side) => `<w:${side} w:w="0" w:type="dxa"/>`).join('') +
  '</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
  `${rows}</w:tbl>`;

interface Case {
  readonly mode: number;
  /** The `w:tblpPr` of the nested table. */
  readonly position?: string;
  /** Lines in the nested header row, and in the ordinary row after it. */
  readonly headers: number;
  readonly body: number;
  /** The page of each nested line: at first, after both edits, and after Alice undoes hers. */
  readonly before: number[];
  readonly after: number[];
  readonly undone: number[];
}

/** A page of twelve 12pt lines: seven lines, then a nested table that opens with a header row. */
const documentOf = ({ mode, position, headers, body }: Case) =>
  zipDocument(
    many('P', 7) +
      table(
        row(
          table(
            row(many('T', headers), '<w:tblHeader/>') + (body ? row(many('B', body)) : ''),
            position
          ) + many('U', 2)
        )
      ) +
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
/** The page of each line of the header row, then of the row after it. */
const nestedPages = (editor: Editor) =>
  lines(editor).flatMap((page, index) =>
    page.filter(({ text }) => /^[TB]/.test(text)).map(() => index)
  );
const select = (editor: Editor, text: string, offset: number) => {
  const paragraphId = lines(editor)
    .flat()
    .find((line) => line.text.startsWith(text))!.id;
  const at = { paragraphId, offset };
  editor.surface!.setSelection({ anchor: at, head: at });
};

const alone: Case = {
  mode: 15,
  headers: 4,
  body: 0,
  before: [0, 0, 0, 0],
  after: [1, 1, 1, 1, 1],
  undone: [0, 0, 0, 0, 0],
};
// After both edits, four header lines fill the 48pt left. The undo adds room for one body line.
const withBody: Case = {
  mode: 15,
  headers: 3,
  body: 2,
  before: [0, 0, 0, 0, 0],
  after: [1, 1, 1, 1, 1, 1],
  undone: [0, 0, 0, 0, 0, 1],
};
const floating = '<w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpY="1"/>';

test.each<[string, Case]>([
  ['an inline nested header row whole', alone],
  ['a floating nested header row whole', { ...alone, position: floating }],
  ['a nested header row with the row after it', withBody],
  [
    'only the row after a nested header row before mode 15',
    { ...withBody, mode: 14, after: [0, 0, 0, 0, 1, 1] },
  ],
])('two editors move %s', async (_name, setup) => {
  const { headers, before, after, undone } = setup;
  const peers = await harness.pair(documentOf(setup));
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
  /** Both editors and a reopened copy show the nested lines on the pages `expected`. */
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

  await converge(before);

  // Alice adds a line above the table while Bob splits a line in the header row.
  peers.pause();
  select(alice, 'P0', 2);
  expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
  select(bob, `T${headers - 1}`, 2);
  expect(bob.exec({ type: 'splitParagraph' }).ok).toBe(true);
  expect(bob.exec({ type: 'insertText', text: `T${headers}` }).ok).toBe(true);
  sync();
  peers.resume();
  await converge(after);

  // Five lines fit again after the undo, and the redo restores the break.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge(undone);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge(after);

  // Bob places the remote caret of Alice in the added header line where Alice sees it.
  select(alice, `T${headers}`, 1);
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
