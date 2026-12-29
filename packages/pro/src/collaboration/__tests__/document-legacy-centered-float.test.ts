/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Before mode 15, a centered w:tblpPr table (CT_TblPPr, ECMA-376 Part 1 §17.4.57; ST_XAlign,
// §22.9.2.18) centers its content between the first cell's left inset and the smallest right
// inset in the last column (w:tcMar, CT_TcMar, §17.4.68). Both editors must move the table
// when a peer removes or restores the row that holds the smallest inset.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { COMPAT_SETTING_URI } from '../../../../core/src/layout/compatibility/compatibility-profile.ts';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, R, REL, W } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('legacy-centered-float-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const cell = (text: string, margin: number) =>
  '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:tcMar>' +
  `<w:left w:w="${margin}" w:type="dxa"/><w:right w:w="${margin}" w:type="dxa"/></w:tcMar></w:tcPr>` +
  `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const row = (left: string, right: string, trailing = 60) =>
  `<w:tr>${cell(left, 60)}${cell(right, trailing)}</w:tr>`;
const rule = (side: string) => `<w:${side} w:val="single" w:sz="4"/>`;
// The 300pt grid starts 45pt into the 390pt text column when the grid itself is centered.
const SOURCE =
  '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="text" w:horzAnchor="margin" w:tblpXSpec="center" w:tblpY="1"/>' +
  `<w:tblW w:w="6000" w:type="dxa"/><w:tblBorders>${rule('left')}${rule('right')}${rule('insideV')}</w:tblBorders>` +
  '<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `${row('Head', 'Total')}${row('Item', 'Value', 0)}${row('Last', 'Sum')}</w:tbl><w:p/>` +
  '<w:sectPr><w:pgSz w:w="9000" w:h="6000"/>' +
  '<w:pgMar w:left="600" w:right="600" w:top="600" w:bottom="600"/></w:sectPr>';
// The same table with a cell that spans both columns (w:gridSpan, CT_DecimalNumber, §17.4.17) in
// a closing row, a page vertical anchor, and a centered w:jc (CT_JcTable, §17.4.28).
const MERGED = SOURCE.replace('w:vertAnchor="text"', 'w:vertAnchor="page"')
  .replace('<w:tblW w:w="6000" w:type="dxa"/>', '$&<w:jc w:val="center"/>')
  .replace(
    '</w:tbl>',
    `<w:tr>${cell('Closing', 60).replace('<w:tcMar>', '<w:gridSpan w:val="2"/><w:tcMar>')}</w:tr></w:tbl>`
  );
const packageOf = (body: string) =>
  zipDocument(body, {
    overrides:
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
    documentRels: `<Relationships xmlns="${REL}"><Relationship Id="settings" Type="${R}/settings" Target="settings.xml"/></Relationships>`,
    extraXml: {
      'word/settings.xml': `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="14"/></w:compat></w:settings>`,
    },
  });

test.each([
  ['plain', SOURCE, 0],
  ['merged', MERGED, 1],
] as const)(
  'both editors move a centered %s table with its smallest trailing margin while a peer types',
  async (_name, body, extraRows) => {
    const peers = await harness.pair(packageOf(body));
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
      const table = editor.surface!.layout().pages[0]!.fragments.find((f) => f.kind === 'table');
      if (!table) throw Error('Missing table');
      const block = table.rows[0]!.cells[0]!.blocks[0]!;
      if (block.kind !== 'paragraph') throw Error('Missing paragraph');
      const { x } = block.lines[0]!.spans[0]!.box;
      return { rows: table.rows.length, left: table.box.x, x, width: table.box.width };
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
      expect(grid(alice).rows).toBe(rows + extraRows);
      // Three rows hold a cell with only its 0.25pt half rule. The other cells have 3pt margins.
      const start = rows === 3 ? 45 - 1.375 : 45;
      expect(grid(alice).left).toBeCloseTo(start, 5);
      expect(grid(alice).x).toBeCloseTo(start + 3, 5);
      expect(grid(alice).width).toBeCloseTo(300, 5);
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
  }
);
