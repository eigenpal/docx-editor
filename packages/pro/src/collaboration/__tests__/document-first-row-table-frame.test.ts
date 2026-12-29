/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The outer w:tcBorders (CT_TcBorders, ECMA-376 Part 1 §17.4.66) of the first row size and
// place an AutoFit table (w:tblLayout, CT_TblLayoutType, §17.4.52) with an automatic w:tblW
// (CT_TblWidth, §17.4.63) in mode 15. Both editors must settle the same grid.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, R, REL, W } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('first-row-table-frame-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const cell = (text: string, side: string, sz: number) =>
  '<w:tc><w:tcPr><w:tcW w:w="3900" w:type="dxa"/><w:tcBorders>' +
  `<w:${side} w:val="single" w:sz="${sz}"/></w:tcBorders></w:tcPr>` +
  `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const row = (left: string, right: string, sz: number) =>
  `<w:tr>${cell(left, 'left', sz)}${cell(right, 'right', sz)}</w:tr>`;
// A 390pt grid fills the text column. The first row has 2pt outer borders, the others 0.5pt.
const SOURCE =
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>' +
  '<w:insideH w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders>' +
  '</w:tblPr><w:tblGrid><w:gridCol w:w="3900"/><w:gridCol w:w="3900"/></w:tblGrid>' +
  `${row('Head', 'Total', 16)}${row('Item', 'Value', 4)}${row('Last', 'Sum', 4)}</w:tbl><w:p/>` +
  '<w:sectPr><w:pgSz w:w="9000" w:h="6000"/>' +
  '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
const DOCUMENT = zipDocument(SOURCE, {
  overrides:
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
  documentRels: `<Relationships xmlns="${REL}"><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
  extraXml: {
    'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="15"/></w:compat></w:settings>`,
  },
});

test('deleting the first row moves the grid in both editors while a peer types', async () => {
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
    return { rows: table.rows.length, x: table.box.x, width: table.box.width };
  };
  const select = (editor: Editor, text: string) => {
    const { session } = editor.surface!;
    const paragraphId = session
      .paragraphIds()
      .find((id) => paragraphTextOf(session.part(), id) === text)!;
    const point = { paragraphId, offset: text.length };
    editor.surface!.setSelection({ anchor: point, head: point });
  };
  const converge = (rows: number, rulePt: number) => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(grid(bob)).toEqual(grid(alice));
    expect(grid(alice).rows).toBe(rows);
    expect(grid(alice).x).toBeCloseTo(margin + rulePt / 2, 5);
    expect(grid(alice).width).toBeCloseTo(390 - rulePt, 5);
  };
  const margin = grid(alice).x - 1;
  converge(3, 2);

  peers.pause();
  select(alice, 'Head');
  select(bob, 'Item');
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  bob.surface!.type('s');
  sync();
  peers.resume();
  converge(2, 0.5);
  expect(alice.findMatches('Items')).toHaveLength(1);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge(3, 2);
  expect(bob.findMatches('Items')).toHaveLength(1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge(2, 0.5);
});
