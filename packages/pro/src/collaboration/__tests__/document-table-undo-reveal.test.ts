/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A border drag edits a table (`w:tbl`, ECMA-376 Part 1, 17.4.37) without a caret in it. Its
// shared undo puts the caret in that table, so the view stays at the change, and both
// participants converge through the drag, a concurrent edit, undo, and redo.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { tableColumnDividerResizeTargetFrom } from '../../../../core/src/layout/table-interaction-targets.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-undo-reveal-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (a: string, b: string) => `<w:tr><w:tc>${p(a)}</w:tc><w:tc>${p(b)}</w:tc></w:tr>`;

test('undo of a border drag puts the caret in the table and converges', async () => {
  const peers = await harness.pair(
    zipDocument(
      `${p('Intro')}<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>` +
        '<w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
        row('A', 'B') +
        row('C', 'D') +
        `</w:tbl>${p('Outro')}`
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
  const converge = () => {
    sync();
    const a = alice.surface!.session.currentPackage();
    const b = bob.surface!.session.currentPackage();
    expect(packageFingerprint(a)).toBe(packageFingerprint(b));
    expect(saveReopenDigest(a)).toEqual(saveReopenDigest(b));
  };
  const idOf = (editor: Editor, text: string) => {
    const id = editor
      .surface!.session.paragraphIds()
      .find((candidate) => paragraphTextOf(editor.surface!.session.part(), candidate) === text);
    if (!id) throw Error(`Missing paragraph ${text}`);
    return id;
  };
  const select = (editor: Editor, text: string) => {
    const caret = { paragraphId: idOf(editor, text), offset: 1 };
    editor.surface!.setSelection({ anchor: caret, head: caret });
  };
  const widths = (editor: Editor) => {
    const table = editor
      .surface!.layout()
      .pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
    if (table?.kind !== 'table') throw Error('Missing table');
    return table.columnEdges;
  };

  select(alice, 'Intro');
  select(bob, 'D');
  const before = widths(alice);
  peers.pause();
  const table = alice
    .surface!.layout()
    .pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
  if (table?.kind !== 'table') throw Error('Missing table');
  const target = tableColumnDividerResizeTargetFrom(
    alice.surface!.layout().revision,
    { table, row: table.rows[0]!, rowIndex: 0 },
    table.rows[0]!.cells[0]!.gridColumnId!,
    table.rows[0]!.cells[1]!.gridColumnId!
  );
  expect(
    alice.exec({
      type: 'commitTableColumnDividerResize',
      target,
      leftWidthTwips: 2000,
      rightWidthTwips: 4000,
    }).ok
  ).toBe(true);
  bob.surface!.type('x');
  sync();
  peers.resume();
  converge();
  expect(widths(bob)).not.toEqual(before);

  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(widths(bob)).toEqual(before);
  expect(alice.findMatches('Dx')).toHaveLength(1);
  // The caret is in the table that the undo changed, not in the paragraph before it.
  expect(alice.surface!.state().selection.head.paragraphId).toBe(idOf(alice, 'A'));

  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(widths(bob)).not.toEqual(before);
});
