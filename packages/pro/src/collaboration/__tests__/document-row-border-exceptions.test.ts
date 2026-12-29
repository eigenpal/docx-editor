/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A w:tblPrEx (CT_TblPrEx, ECMA-376 Part 1 §17.4.60) can change the outer w:tblBorders
// (CT_TblBorders, §17.4.39) of one row. Before mode 15, an AutoFit table (w:tblLayout,
// CT_TblLayoutType, §17.4.52) keeps its text on the text edge. Both editors must settle
// the same grid when a peer removes or restores that row.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, R, REL, W } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('row-border-exceptions-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const cell = (text: string) =>
  '<w:tc><w:tcPr><w:tcW w:w="3900" w:type="dxa"/></w:tcPr>' +
  `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const EXCEPTION =
  '<w:tblPrEx><w:tblBorders><w:left w:val="single" w:sz="4"/>' +
  '<w:right w:val="single" w:sz="4"/></w:tblBorders></w:tblPrEx>';
const row = (left: string, right: string, exception = '') =>
  `<w:tr>${exception}${cell(left)}${cell(right)}</w:tr>`;
// The 390pt grid fits the text column and its two 5.4pt outer cell margins.
const SOURCE =
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblInd w:w="0" w:type="dxa"/>' +
  '<w:tblCellMar><w:left w:w="108" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar>' +
  '</w:tblPr><w:tblGrid><w:gridCol w:w="3900"/><w:gridCol w:w="3900"/></w:tblGrid>' +
  `${row('Head', 'Total')}${row('Item', 'Value', EXCEPTION)}${row('Last', 'Sum')}</w:tbl><w:p/>` +
  '<w:sectPr><w:pgSz w:w="9000" w:h="6000"/>' +
  '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
const DOCUMENT = zipDocument(SOURCE, {
  overrides:
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
  documentRels: `<Relationships xmlns="${REL}"><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
  extraXml: {
    'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="14"/></w:compat></w:settings>`,
  },
});

test('a row with its own borders keeps the shared grid in both editors while a peer types', async () => {
  const peers = await harness.pair(DOCUMENT);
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
  const grid = (editor: Editor) => {
    const table = editor.surface!.layout().pages[0]!.fragments[0]!;
    if (table.kind !== 'table') throw Error('Missing table');
    const block = table.rows[0]!.cells[0]!.blocks[0]!;
    if (block.kind !== 'paragraph') throw Error('Missing paragraph');
    const { x } = block.lines[0]!.spans[0]!.box;
    return { rows: table.rows.length, x, inset: x - table.box.x, width: table.box.width };
  };
  const select = (editor: Editor, text: string) => {
    const { session } = editor.surface!;
    const paragraphId = session
      .paragraphIds()
      .find((id) => paragraphTextOf(session.part(), id) === text)!;
    const point = { paragraphId, offset: text.length };
    editor.surface!.setSelection({ anchor: point, head: point });
  };
  const converge = (rows: number) => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(grid(bob)).toEqual(grid(alice));
    expect(grid(alice).rows).toBe(rows);
    // The first cell margin sits outside the text edge, with or without the exception.
    expect(grid(alice).x).toBeCloseTo(0, 5);
    expect(grid(alice).inset).toBeCloseTo(5.4, 5);
    expect(grid(alice).width).toBeCloseTo(390, 5);
  };
  converge(3);

  peers.pause();
  select(alice, 'Item');
  select(bob, 'Last');
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  bob.surface!.type('s');
  sync();
  peers.resume();
  converge(2);
  expect(alice.findMatches('Lasts')).toHaveLength(1);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge(3);
  expect(bob.findMatches('Lasts')).toHaveLength(1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge(2);
});
