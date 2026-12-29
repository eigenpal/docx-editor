/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A vertical merge (`w:vMerge`, CT_VMerge, ECMA-376 Part 1 §17.4.84) over `hRule="exact"` rows
// (`w:trHeight`, CT_Height, §17.4.80) holds a nested table with a header row (`w:tblHeader`,
// CT_OnOff, §17.4.49). Two editors must show all merged text once, on the same page.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, type BlockFragmentRecord } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('carried-nested-header', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const p = (text: string) =>
  '<w:p><w:pPr><w:widowControl w:val="0"/>' +
  '<w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/></w:pPr>' +
  `${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
const tc = (content: string, properties = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>${properties}</w:tcPr>${content}</w:tc>`;
const tr = (properties: string, cells: string) =>
  `<w:tr><w:trPr>${properties}</w:trPr>${cells}</w:tr>`;
const table = (columns: number, rows: string) =>
  '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
  `${'<w:gridCol w:w="2000"/>'.repeat(columns)}</w:tblGrid>${rows}</w:tbl>`;
const exact = (twips: number) => `<w:trHeight w:val="${twips}" w:hRule="exact"/>`;
const RESTART = '<w:vMerge w:val="restart"/>';
const COVERED = tc(p(''), '<w:vMerge/>');

/** Eight 14pt lines on a 170pt page body, then rows of 6pt, 50pt, and 20pt. */
const source = () =>
  zipDocument(
    Array.from({ length: 8 }, (_, i) => p(`Lead${i}`)).join('') +
      table(
        3,
        tr(
          exact(120),
          tc(p('H0') + table(1, tr('<w:tblHeader/>', tc(p('T0')))) + p('H1'), RESTART) +
            tc(p('M0')) +
            tc(p('L0'), RESTART)
        ) +
          tr(exact(1000), COVERED + tc(p('M1')) + COVERED) +
          tr(exact(400), tc(p('K2')) + tc(p('M2')) + COVERED)
      ) +
      p('End') +
      '<w:sectPr><w:pgSz w:w="7000" w:h="4200"/><w:pgMar w:top="400" w:bottom="400" ' +
      'w:left="400" w:right="400" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>',
    {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
      extraXml: {
        'word/settings.xml':
          `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
          'w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>',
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
/** The table text on each page. */
const cellTexts = (editor: Editor) =>
  lines(editor).map((page) =>
    page.map((line) => line.text).filter((text) => /^[HTLMK]\d/.test(text))
  );

test('two editors continue merged text with a nested header row alike', async () => {
  const peers = await harness.pair(source());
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
  /** Both editors and a reopened copy show the same text on the same pages. */
  const converge = async (expected: string[][]) => {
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
    for (const editor of [alice, bob, cold]) expect(cellTexts(editor)).toEqual(expected);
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

  await converge([
    ['H0', 'T0', 'H1', 'M0', 'L0', 'M1'],
    ['K2', 'M2'],
  ]);

  // Alice adds a line above the table while Bob types in the nested header row. Only the 6pt
  // head row still fits, so all merged text moves to the next page.
  peers.pause();
  select(alice, 'Lead0', 2);
  expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
  select(bob, 'T0', 2);
  expect(bob.exec({ type: 'insertText', text: 'b' }).ok).toBe(true);
  sync();
  peers.resume();
  const pushed = [['M0'], ['H0', 'T0b', 'H1', 'L0', 'M1', 'K2', 'M2']];
  await converge(pushed);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge([
    ['H0', 'T0b', 'H1', 'M0', 'L0', 'M1'],
    ['K2', 'M2'],
  ]);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge(pushed);

  // Alice deletes the text of the neighboring merged cell while Bob types at its end.
  peers.pause();
  select(alice, 'L0', 0, 2);
  expect(alice.exec({ type: 'deleteText' }).ok).toBe(true);
  select(bob, 'L0', 2);
  expect(bob.exec({ type: 'insertText', text: 'L9' }).ok).toBe(true);
  sync();
  peers.resume();
  await converge([['M0'], ['H0', 'T0b', 'H1', 'L9', 'M1', 'K2', 'M2']]);

  // Bob places the remote caret of Alice in the continued nested header row.
  select(alice, 'T0b', 1);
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
