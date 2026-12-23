/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two editors drag a column divider with pointer events while the other participant edits.
// A drag writes `w:gridCol` (CT_TblGridCol, ECMA-376 Part 1 17.4.16) in the shared `w:tbl`
// (CT_Tbl, 17.4.37). Hover handles stay local to each participant.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { paragraphTextOf } from '../../../../core/src/store/store/tree-ops.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('table-divider-drag-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
  document.body.replaceChildren();
});

const HANDLE = '.docx-table-divider-handle';
const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const BODY =
  '<w:p><w:r><w:t>Before</w:t></w:r></w:p>' +
  '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `<w:tr>${cell('A')}${cell('B')}</w:tr><w:tr>${cell('C')}${cell('D')}</w:tr></w:tbl><w:p/>`;

async function mountPair() {
  const peers = await harness.pair(zipDocument(BODY));
  const mount = (peer: typeof peers.alice) => {
    peer.detach();
    const container = document.body.appendChild(document.createElement('div'));
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return { editor, container };
  };
  const alice = mount(peers.alice);
  const bob = mount(peers.bob);
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const packageOf = (peer: typeof alice) => peer.editor.surface!.session.currentPackage();
  const converge = () => {
    sync();
    expect(packageFingerprint(packageOf(alice))).toBe(packageFingerprint(packageOf(bob)));
    expect(saveReopenDigest(packageOf(alice))).toEqual(saveReopenDigest(packageOf(bob)));
  };
  const tableOf = (editor: Editor) => {
    const table = editor.surface!.layout().pages[0]!.fragments.find((f) => f.kind === 'table');
    return table?.kind === 'table' ? table : null;
  };
  const edge = (editor: Editor) => tableOf(editor)!.columnEdges[1]!;
  const pointer = (peer: typeof alice, target: EventTarget, type: string, dx = 0) => {
    const { surface } = peer.editor;
    const scale = surface!.overlayCoordinates().paintScale;
    const origin = surface!.layout().pages[0]!.contentBox;
    const table = tableOf(peer.editor);
    const at = table
      ? { x: table.box.x + table.columnEdges[1]!, y: table.box.y + table.rows[0]!.box.height / 2 }
      : { x: 0, y: 0 };
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        buttons: type === 'pointermove' && dx === 0 ? 0 : 1,
        clientX: (origin.x + at.x) * scale + dx,
        clientY: (origin.y + at.y) * scale,
      })
    );
    return scale;
  };
  const hover = (peer: typeof alice) => {
    pointer(peer, peer.container.querySelector('.docx-pages')!, 'pointermove');
    return peer.container.querySelector<HTMLElement>(HANDLE);
  };
  const select = (editor: Editor, text: string) => {
    const session = editor.surface!.session;
    const id = session.paragraphIds().find((p) => paragraphTextOf(session.part(), p) === text)!;
    const caret = { paragraphId: id, offset: text.length };
    editor.surface!.setSelection({ anchor: caret, head: caret });
  };
  return { peers, alice, bob, sync, converge, tableOf, edge, pointer, hover, select };
}

test('a divider drag converges with concurrent typing, undo, redo, and a late participant', async () => {
  const { peers, alice, bob, sync, converge, edge, pointer, hover, select } = await mountPair();
  const start = edge(alice.editor);
  const handle = hover(alice)!;
  expect(handle).not.toBeNull();
  // Hover is local. The other participant sees no handle.
  expect(bob.container.querySelector(HANDLE)).toBeNull();

  pointer(alice, handle, 'pointerdown');
  peers.pause();
  select(bob.editor, 'D');
  bob.editor.surface!.type('y');
  const scale = pointer(alice, document, 'pointermove', 12);
  pointer(alice, document, 'pointerup', 12);
  sync();
  peers.resume();
  converge();
  expect(edge(bob.editor)).toBeCloseTo(start + 12 / scale, 1);
  expect(edge(alice.editor)).toBe(edge(bob.editor));
  expect(alice.editor.findMatches('Dy')).toHaveLength(1);
  const widened = edge(bob.editor);

  expect(alice.editor.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(edge(bob.editor)).toBeCloseTo(start, 2);
  expect(bob.editor.findMatches('Dy')).toHaveLength(1);
  expect(alice.editor.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(edge(bob.editor)).toBe(widened);

  const late = await harness.join(peers.alice, 'late');
  expect(saveReopenDigest(late.store.currentPackage())).toEqual(
    saveReopenDigest(alice.editor.surface!.session.currentPackage())
  );
});

test('a remote edit during a drag refuses that resize, and the next drag succeeds', async () => {
  const { alice, bob, sync, converge, edge, pointer, hover, select } = await mountPair();
  const start = edge(alice.editor);
  pointer(alice, hover(alice)!, 'pointerdown');
  select(bob.editor, 'B');
  bob.editor.surface!.type('x');
  sync();
  expect(alice.editor.findMatches('Bx')).toHaveLength(1);
  pointer(alice, document, 'pointermove', 12);
  pointer(alice, document, 'pointerup', 12);
  converge();
  expect(edge(alice.editor)).toBe(start);

  pointer(alice, hover(alice)!, 'pointerdown');
  const scale = pointer(alice, document, 'pointermove', 12);
  pointer(alice, document, 'pointerup', 12);
  converge();
  expect(edge(bob.editor)).toBeCloseTo(start + 12 / scale, 1);
});

test('a divider drag changes nothing after the other participant deletes the table', async () => {
  const { alice, bob, sync, converge, tableOf, pointer, hover, select } = await mountPair();
  const handle = hover(alice)!;
  pointer(alice, handle, 'pointerdown');
  pointer(alice, document, 'pointermove', 12);
  select(bob.editor, 'A');
  expect(bob.editor.exec({ type: 'deleteTable' }).ok).toBe(true);
  sync();
  expect(tableOf(alice.editor)).toBeNull();
  const revision = alice.editor.surface!.session.packageRevision();
  pointer(alice, document, 'pointerup', 12);
  expect(alice.editor.surface!.session.packageRevision()).toBe(revision);
  expect(alice.container.querySelector(HANDLE)).toBeNull();
  converge();
  expect(tableOf(bob.editor)).toBeNull();
});
