/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A column drag in an autofit table (`w:tblLayout`, ECMA-376 Part 1 17.4.52) writes the painted
// widths to every `w:gridCol` (17.4.16) and `w:tcW` (17.4.71) and keeps autofit layout.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { tableColumnDividerResizeTargetFrom } from '../../../../core/src/layout/table-interaction-targets.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-autofit-resize-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const WIDTHS = [3000, 300, 2700];
const cell = (text: string, width: number) =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const row = (texts: readonly string[]) =>
  `<w:tr>${texts.map((text, i) => cell(text, WIDTHS[i]!)).join('')}</w:tr>`;

test('an autofit column drag converges with concurrent edits, history, deletion, and reconnect', async () => {
  const peers = await harness.pair(
    zipDocument(
      '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid>' +
        WIDTHS.map((width) => `<w:gridCol w:w="${width}"/>`).join('') +
        '</w:tblGrid>' +
        row(['Carrier', 'Premiumpremium', 'Notes']) +
        row(['A', 'B', 'C']) +
        row(['D', 'E', 'F']) +
        '</w:tbl><w:p/>'
    )
  );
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
  const tableOf = (editor: Editor) => {
    const table = editor
      .surface!.layout()
      .pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
    if (table?.kind !== 'table') throw Error('Missing table');
    return table;
  };
  const xml = (editor: Editor) => serializeOoxmlPart(editor.surface!.session.part());
  const converge = () => {
    sync();
    const a = alice.surface!.session.currentPackage();
    const b = bob.surface!.session.currentPackage();
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
    expect(tableOf(alice).columnEdges).toEqual(tableOf(bob).columnEdges);
  };
  const select = (editor: Editor, text: string) => {
    const paragraphId = editor
      .surface!.session.paragraphIds()
      .find((id) => paragraphTextOf(editor.surface!.session.part(), id) === text);
    if (!paragraphId) throw Error('Missing paragraph');
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 1 },
      head: { paragraphId, offset: 1 },
    });
  };
  const painted = (editor: Editor) => {
    const edges = tableOf(editor).columnEdges;
    return edges.slice(1).map((edge, i) => Math.round((edge - edges[i]!) * 20));
  };
  const before = painted(alice);
  expect(before).not.toEqual(WIDTHS);

  select(bob, 'B');
  peers.pause();
  const table = tableOf(alice);
  const target = tableColumnDividerResizeTargetFrom(
    alice.surface!.layout().revision,
    { table, row: table.rows[1]!, rowIndex: 1 },
    table.rows[1]!.cells[0]!.gridColumnId!,
    table.rows[1]!.cells[1]!.gridColumnId!
  );
  expect(
    alice.exec({
      type: 'commitTableColumnDividerResize',
      target,
      leftWidthTwips: before[0]! - 200,
      rightWidthTwips: before[1]! + 200,
      layoutWidthsTwips: before,
    }).ok
  ).toBe(true);
  bob.surface!.type('x');
  sync();
  peers.resume();
  converge();
  expect(alice.findMatches('Bx')).toHaveLength(1);
  expect(xml(alice)).toContain('tblGrid');
  expect(xml(alice)).not.toContain('tblLayout');
  expect(painted(alice)[2]).toBe(before[2]);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(painted(bob)).toEqual(before);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(xml(bob)).not.toContain('tblLayout');

  peers.pause();
  select(alice, 'E');
  select(bob, 'E');
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  bob.surface!.type('y');
  sync();
  peers.resume();
  converge();
  expect(bob.findMatches('Ey')).toHaveLength(0);
  const late = await harness.join(peers.alice, 'late');
  expect(saveReopenDigest(late.store.currentPackage())).toEqual(
    saveReopenDigest(alice.surface!.session.currentPackage())
  );
});
