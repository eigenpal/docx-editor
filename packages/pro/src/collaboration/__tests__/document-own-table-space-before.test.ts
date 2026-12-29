/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A first line that finds no room beside the floating table of its paragraph (`w:tblpPr`,
// CT_TblPPr, ECMA-376 Part 1 §17.4.57) moves below it and keeps its space before (`w:spacing`,
// CT_Spacing, §17.3.1.33) at the page top. The rule changes local layout only, so two editors must
// place the same lines, also while a peer makes the line fit beside the table.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, type BlockFragmentRecord } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('own-table-space-before', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const p = (text: string, before = 0) =>
  `<w:p><w:pPr><w:spacing w:before="${before}" w:after="0" w:line="240" w:lineRule="exact"/>` +
  `</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

/** A centered 382.5pt table in a 468pt text area, from 7.35pt to 110.7pt below the page top. */
const documentOf = () =>
  zipDocument(
    '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="text" ' +
      'w:horzAnchor="margin" w:tblpXSpec="center" w:tblpY="147"/><w:tblW w:w="7650" w:type="dxa"/>' +
      '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="7650"/></w:tblGrid>' +
      '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="2067"/></w:trPr>' +
      `<w:tc><w:tcPr><w:tcW w:w="7650" w:type="dxa"/></w:tcPr>${p('Cell')}</w:tc></w:tr></w:tbl>` +
      p('Unbreakable', 600) +
      p('Tail') +
      '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" ' +
      'w:left="1440" w:right="1440" w:header="0" w:footer="0"/></w:sectPr>',
    {
      overrides:
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
      documentRels: `<Relationships xmlns="${REL}"><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
      extraXml: {
        'word/settings.xml':
          `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" ` +
          `w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`,
      },
    }
  );

const linesIn = (block: BlockFragmentRecord): { id: string; text: string; box: { y: number } }[] =>
  block.kind === 'paragraph'
    ? block.lines.map((line) => ({
        id: block.paragraphId,
        text: line.spans.map((span) => span.text).join(''),
        box: line.box,
      }))
    : block.rows.flatMap((row) => row.cells.flatMap((cell) => cell.blocks.flatMap(linesIn)));
const lines = (editor: Editor) =>
  editor.surface!.layout().pages.flatMap((page) => page.fragments.flatMap(linesIn));
/** Text and geometry. A reopened copy has its own paragraph ids. */
const placed = (editor: Editor) => lines(editor).map(({ text, box }) => ({ text, box }));
const select = (editor: Editor, text: string, from: number, to = from) => {
  const paragraphId = lines(editor).find((line) => line.text === text)!.id;
  editor.surface!.setSelection({
    anchor: { paragraphId, offset: from },
    head: { paragraphId, offset: to },
  });
};

/** Below the table with 30pt before, and the page top beside the table. */
const BELOW = 110.7 + 30;

test('two editors keep the space before below a table that leaves no room', async () => {
  const peers = await harness.pair(documentOf());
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
  /** Both editors and a reopened copy place the first body line, `text`, at `y`. */
  const converge = async (text: string, y: number) => {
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
    const [first, tail] = lines(alice).filter((line) => !line.text.startsWith('Cell'));
    expect(first!.text).toBe(text);
    expect(first!.box.y).toBeCloseTo(y, 2);
    expect(tail!.text).toBe('Tail');
  };

  await converge('Unbreakable', BELOW);

  // Alice types in the heading while Bob types in the table.
  peers.pause();
  select(alice, 'Unbreakable', 11);
  expect(alice.exec({ type: 'insertText', text: 's' }).ok).toBe(true);
  select(bob, 'Cell', 4);
  expect(bob.exec({ type: 'insertText', text: ' edited' }).ok).toBe(true);
  sync();
  peers.resume();
  await converge('Unbreakables', BELOW);

  // Alice deletes most of the word while Bob deletes its end. The rest fits at the page top.
  peers.pause();
  select(alice, 'Unbreakables', 2, 10);
  expect(alice.surface!.deleteSelection()).toBe(true);
  select(bob, 'Unbreakables', 10, 12);
  expect(bob.surface!.deleteSelection()).toBe(true);
  sync();
  peers.resume();
  await converge('Un', 0);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge('Unbreakabl', BELOW);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  await converge('Un', 0);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  await converge('Unbreakabl', BELOW);

  // Bob places the remote caret of Alice in the moved line where Alice sees it.
  select(alice, 'Unbreakabl', 2);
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
