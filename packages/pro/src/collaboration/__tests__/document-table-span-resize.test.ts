/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { caretAt } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { tableColumnDividerResizeTargetFrom } from '../../../../core/src/layout/table-interaction-targets.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-span-resize-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});
const cell = (text: string) =>
  `<w:tc>${['B', 'E'].includes(text) ? '<w:tcPr><w:tcBorders><w:left w:val="nil"/></w:tcBorders></w:tcPr>' : ''}<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;

function mountPeers(peers: Awaited<ReturnType<typeof harness.pair>>) {
  const aliceContainer = document.createElement('div');
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: peer === peers.alice ? aliceContainer : document.createElement('div'),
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
  const checkPeers = () => {
    sync();
    const a = alice.surface!.session.currentPackage();
    const b = bob.surface!.session.currentPackage();
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
    expect(tableOf(alice).columnEdges).toEqual(tableOf(bob).columnEdges);
  };
  const drag = (x: number, y: number, dx: number, dy: number) => {
    const origin = alice.surface!.layout().pages[0]!.contentBox;
    const scale = alice.surface!.overlayCoordinates().paintScale;
    const pointer = (type: string, moved: boolean, buttons: number) =>
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 1,
        clientX: (origin.x + x) * scale + (moved ? dx : 0),
        clientY: (origin.y + y) * scale + (moved ? dy : 0),
        buttons,
      });
    aliceContainer.querySelector('.docx-pages')!.dispatchEvent(pointer('pointermove', false, 0));
    const handle = aliceContainer.querySelector(
      dy ? '.docx-table-row-divider-handle' : '.docx-table-divider-handle'
    )!;
    handle.dispatchEvent(pointer('pointerdown', false, 1));
    document.dispatchEvent(pointer('pointermove', true, 1));
    document.dispatchEvent(pointer('pointerup', true, 0));
    checkPeers();
  };
  return { alice, bob, aliceContainer, sync, tableOf, checkPeers, drag };
}

test('peers keep the dragged row height when cells have bottom margins', async () => {
  const peers = await harness.pair(
    zipDocument(
      '<w:tbl><w:tblPr><w:tblCellMar><w:bottom w:w="120" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
        '<w:tr><w:trPr><w:trHeight w:hRule="atLeast" w:val="720"/></w:trPr>' +
        cell('Address') +
        '</w:tr><w:tr>' +
        cell('Notes') +
        '</w:tr></w:tbl><w:p/>'
    )
  );
  const { alice, bob, tableOf, checkPeers, drag } = mountPeers(peers);
  const row = tableOf(alice).rows[0]!.box;
  const scale = alice.surface!.overlayCoordinates().paintScale;
  drag(row.x + row.width / 2, row.y + row.height, 0, 12);
  const height = () => tableOf(bob).rows[0]!.box.height;
  expect(height()).toBeCloseTo(row.height + 12 / scale, 2);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  checkPeers();
  expect(height()).toBeCloseTo(row.height, 2);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  checkPeers();
  expect(height()).toBeCloseTo(row.height + 12 / scale, 2);
});

test('peers can widen a narrow column with a short drag', async () => {
  const peers = await harness.pair(
    zipDocument(
      '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
        '<w:gridCol w:w="113"/><w:gridCol w:w="1247"/></w:tblGrid>' +
        `<w:tr>${cell('')}${cell('Notes')}</w:tr></w:tbl><w:p/>`
    )
  );
  const { alice, bob, tableOf, checkPeers, drag } = mountPeers(peers);
  const surface = alice.surface!;
  const scale = surface.overlayCoordinates().paintScale;
  const table = tableOf(alice);
  const row = table.rows[0]!;
  const start = table.columnEdges[1]!;
  const x = table.box.x + start;
  const y = row.box.y + row.box.height / 2;
  drag(x, y, 6, 0);
  expect(tableOf(bob).columnEdges[1]).toBeCloseTo(start + 6 / scale, 2);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  checkPeers();
  expect(tableOf(bob).columnEdges[1]).toBeCloseTo(start, 2);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  checkPeers();
  expect(tableOf(bob).columnEdges[1]).toBeCloseTo(start + 6 / scale, 2);
});

test('peers can resize the outer divider next to a nested table independently', async () => {
  // ECMA-376 Part 1 §17.4.65 permits a w:tbl (CT_Tbl, §17.4.37) inside a w:tc (CT_Tc).
  const inner =
    '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
    '<w:gridCol w:w="1200"/><w:gridCol w:w="1200"/></w:tblGrid>' +
    `<w:tr>${cell('First')}${cell('Second')}</w:tr></w:tbl>`;
  const peers = await harness.pair(
    zipDocument(
      '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/>' +
        '<w:tblCellMar><w:left w:type="dxa" w:w="0"/></w:tblCellMar></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="3600"/></w:tblGrid>' +
        `<w:tr>${cell('Outer')}<w:tc>${inner}<w:p/></w:tc></w:tr></w:tbl><w:p/>`
    )
  );
  const { alice, bob, tableOf, drag, checkPeers } = mountPeers(peers);
  const nested = (editor: Editor) => {
    const table = tableOf(editor).rows[0]!.cells[1]!.blocks.find((block) => block.kind === 'table');
    if (table?.kind !== 'table') throw Error('Missing nested table');
    return table;
  };
  const outer = tableOf(alice);
  const start = outer.columnEdges[1]!;
  const inside = nested(alice);
  const scale = alice.surface!.overlayCoordinates().paintScale;
  const y = inside.rows[0]!.box.y + inside.rows[0]!.box.height / 2;
  drag(outer.box.x + start, y, 8, 0);
  expect(tableOf(bob).columnEdges[1]).toBeCloseTo(start + 8 / scale, 2);
  expect(nested(bob).columnEdges).toEqual(inside.columnEdges);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  checkPeers();
  expect(tableOf(bob).columnEdges).toEqual(outer.columnEdges);
  drag(inside.box.x + inside.columnEdges[1]!, y, -8, 0);
  expect(nested(bob).columnEdges[1]).toBeCloseTo(inside.columnEdges[1]! - 8 / scale, 2);
  expect(tableOf(bob).columnEdges).toEqual(outer.columnEdges);
});

test('peers resize a border between two spans without moving the neighboring grid lines', async () => {
  const span = '<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p/></w:tc>';
  const peers = await harness.pair(
    zipDocument(
      '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
        '<w:gridCol w:w="1800"/><w:gridCol w:w="130"/><w:gridCol w:w="80"/><w:gridCol w:w="1400"/>' +
        '</w:tblGrid>' +
        `<w:tr>${span}${span}</w:tr>`.repeat(2) +
        '</w:tbl><w:p/>'
    )
  );
  const { alice, bob, tableOf, checkPeers, drag } = mountPeers(peers);
  const table = tableOf(alice);
  const scale = alice.surface!.overlayCoordinates().paintScale;
  const row = table.rows[1]!.box;
  drag(table.box.x + table.columnEdges[2]!, row.y + row.height / 2, -6, 0);
  const edges = tableOf(bob).columnEdges;
  for (const [i, edge] of table.columnEdges.entries()) {
    expect(edges[i]).toBeCloseTo(i === 2 ? edge - 6 / scale : edge, 2);
  }
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  checkPeers();
  expect(tableOf(bob).columnEdges).toEqual(table.columnEdges);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  checkPeers();
  expect(tableOf(bob).columnEdges).toEqual(edges);
});

test('resizing below merged headers converges with concurrent edits, history, deletion, and reconnect', async () => {
  const peers = await harness.pair(
    zipDocument(
      '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblBorders><w:left w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/><w:insideV w:val="single" w:sz="4"/></w:tblBorders></w:tblPr><w:tblGrid>' +
        '<w:gridCol w:w="2000"/>'.repeat(3) +
        '</w:tblGrid>' +
        '<w:tr>' +
        '<w:tc><w:tcPr><w:tcBorders><w:left w:val="nil"/></w:tcBorders></w:tcPr><w:p/></w:tc>' +
        '<w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr><w:p><w:r><w:t>Heading</w:t></w:r></w:p></w:tc></w:tr>' +
        '<w:tr>' +
        cell('A') +
        cell('B') +
        cell('C') +
        '</w:tr>' +
        '<w:tr>' +
        cell('D') +
        cell('E') +
        cell('F') +
        '</w:tr></w:tbl><w:p/>',
      {
        overrides:
          '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>',
        documentRels:
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="settings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
        extraXml: {
          'word/settings.xml':
            '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>',
        },
      }
    )
  );
  const { alice, bob, aliceContainer, sync, tableOf, checkPeers } = mountPeers(peers);
  const converge = () => {
    checkPeers();
    for (const editor of [alice, bob]) {
      for (const row of tableOf(editor).rows.slice(1)) {
        expect(row.cells[0]!.borders?.right?.widthPt).toBe(0.5);
      }
    }
  };
  const select = (editor: Editor, text: string) => {
    const paragraphId = editor
      .surface!.session.paragraphIds()
      .find((id) => paragraphTextOf(editor.surface!.session.part(), id)?.includes(text));
    if (!paragraphId) throw Error('Missing paragraph');
    editor.surface!.setSelection({
      anchor: { paragraphId: paragraphId, offset: 0 },
      head: { paragraphId: paragraphId, offset: 0 },
    });
    return paragraphId;
  };
  select(bob, 'B');
  const resize = () => {
    const table = tableOf(alice);
    const row = table.rows[1]!;
    const target = tableColumnDividerResizeTargetFrom(
      alice.surface!.layout().revision,
      { table, row, rowIndex: 1 },
      row.cells[0]!.gridColumnId!,
      row.cells[1]!.gridColumnId!
    );
    expect(
      alice.exec({
        type: 'commitTableColumnDividerResize',
        target,
        leftWidthTwips: 2400,
        rightWidthTwips: 1600,
      }).ok
    ).toBe(true);
  };
  peers.pause();
  resize();
  // A remote text change must keep the active guide on the unchanged second divider.
  const table = tableOf(alice);
  const row = table.rows[1]!;
  const origin = alice.surface!.layout().pages[0]!.contentBox;
  const scale = alice.surface!.overlayCoordinates().paintScale;
  const pages = aliceContainer.querySelector<HTMLElement>('.docx-pages')!;
  pages.dispatchEvent(
    new PointerEvent('pointermove', {
      bubbles: true,
      pointerId: 1,
      clientX: (origin.x + table.box.x + table.columnEdges[2]!) * scale,
      clientY: (origin.y + row.box.y + row.box.height / 2) * scale,
    })
  );
  const guide = () => aliceContainer.querySelector<HTMLElement>('.docx-table-divider-handle');
  await new Promise((resolve) => setTimeout(resolve, 350));
  const activeGuide = guide();
  expect(activeGuide?.dataset.active).toBe('true');
  bob.surface!.type('Concurrent');
  sync();
  peers.resume();
  converge();
  expect(alice.findMatches('Concurrent')).toHaveLength(1);
  expect(guide()).toBe(activeGuide);
  expect(guide()?.dataset.active).toBe('true');
  expect(tableOf(alice).columnEdges[1]).toBeCloseTo(120, 4);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(tableOf(alice).columnEdges[1]).toBeCloseTo(100, 4);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  select(alice, 'Concurrent');
  applyAwarenessUpdate(
    peers.bob.awareness,
    encodeAwarenessUpdate(peers.alice.awareness, [peers.alice.ydoc.clientID]),
    'test'
  );
  const remote = peers.bob.room.session.remoteSelections()[0]!;
  const remoteCaret = caretAt(bob.surface!.layout(), {
    paragraphId: remote.head.nodeId,
    offset: remote.head.offset,
  });
  const localCaret = caretAt(alice.surface!.layout(), alice.surface!.state().selection.head);
  expect(remoteCaret).toEqual(localCaret);
  peers.pause();
  select(alice, 'Concurrent');
  select(bob, 'Concurrent');
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  bob.surface!.type('Deleted');
  sync();
  peers.resume();
  converge();
  expect(bob.findMatches('Deleted')).toHaveLength(0);
  const late = await harness.join(peers.alice, 'late');
  expect(saveReopenDigest(late.store.currentPackage())).toEqual(
    saveReopenDigest(alice.surface!.session.currentPackage())
  );
});
