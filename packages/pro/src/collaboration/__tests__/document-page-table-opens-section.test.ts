/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A page-anchored floating table (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1 §17.4.57) opens its
// section, so the paragraph after it drops its space before (`w:spacing`, CT_Spacing, §17.3.1.33)
// at the page top. The rule changes local layout only, so two editors must place the same lines.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt, type BlockFragmentRecord } from '@docx-editor.dev/core/layout';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, R, REL, W, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('page-table-opens-section', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const p = (text: string, before = 0) =>
  `<w:p><w:pPr><w:spacing w:before="${before}" w:after="0" w:line="240" w:lineRule="exact"/>` +
  `</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

/** A leading page-anchored table, then a paragraph with 18pt before. The margins are 72pt. */
const documentOf = (mode: number, y: number, width: number) =>
  zipDocument(
    '<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:vertAnchor="page" ' +
      `w:horzAnchor="margin" w:tblpX="0" w:tblpY="${y}"/><w:tblW w:w="${width}" w:type="dxa"/>` +
      `<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid>` +
      '<w:tr><w:trPr><w:trHeight w:hRule="exact" w:val="3540"/></w:trPr>' +
      `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${p('Cell')}</w:tc></w:tr></w:tbl>` +
      p('First', 360) +
      p('Second') +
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
          `w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`,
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

for (const [name, mode, y, width] of [
  ['a wide table below the text in mode 15', 15, 3046, 9350],
  ['a narrow table at the page top in mode 14', 14, 1440, 4560],
] as const)
  test(`two editors start the text at the page top after ${name}`, async () => {
    const peers = await harness.pair(documentOf(mode, y, width));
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
    /** Both editors and a reopened copy show `texts`, one 12pt line each from the page top. */
    const converge = async (...texts: string[]) => {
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
      const body = lines(alice).filter(({ text }) => !text.startsWith('Cell'));
      expect(body.map(({ text }) => text)).toEqual(texts);
      for (const [index, line] of body.entries()) expect(line.box.y).toBeCloseTo(index * 12, 5);
    };

    await converge('First', 'Second', 'Tail');

    // Alice types in the first paragraph while Bob types in the table and splits a later line.
    peers.pause();
    select(alice, 'First', 5);
    expect(alice.exec({ type: 'insertText', text: ' edited' }).ok).toBe(true);
    select(bob, 'Cell', 4);
    expect(bob.exec({ type: 'insertText', text: ' edited' }).ok).toBe(true);
    select(bob, 'Second', 3);
    expect(bob.exec({ type: 'splitParagraph' }).ok).toBe(true);
    sync();
    peers.resume();
    await converge('First edited', 'Sec', 'ond', 'Tail');

    // Alice deletes text in the first paragraph while Bob types at its end.
    peers.pause();
    select(alice, 'First edited', 0, 6);
    expect(alice.surface!.deleteSelection()).toBe(true);
    select(bob, 'First edited', 12);
    expect(bob.exec({ type: 'insertText', text: '!' }).ok).toBe(true);
    sync();
    peers.resume();
    await converge('edited!', 'Sec', 'ond', 'Tail');

    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    await converge('First edited!', 'Sec', 'ond', 'Tail');
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    await converge('edited!', 'Sec', 'ond', 'Tail');

    // Bob places the remote caret of Alice in the first paragraph where Alice sees it.
    select(alice, 'edited!', 2);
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
