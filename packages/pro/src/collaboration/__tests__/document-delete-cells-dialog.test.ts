/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// The Delete cells dialog in a collaboration session. Rows deleted from the dialog replicate
// and undo on both peers (`w:tr`, `CT_Row`, ECMA-376 Part 1 §17.4.78). When a collaborator
// deletes some of the selected cells while the dialog is open, OK is refused with a stable
// reason, and nothing else is deleted.
import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor, type DeleteCellsSession } from '@docx-editor.dev/core/editor';
import { reviewModule } from '../../review/review-module.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('delete-cells-dialog-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (r: number) =>
  `<w:tr>${[1, 2].map((c) => `<w:tc>${p(`R${r}C${c}`)}</w:tc>`).join('')}</w:tr>`;
const TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `${row(1)}${row(2)}${row(3)}${row(4)}</w:tbl>`;

async function pair() {
  const peers = await harness.pair(zipDocument(p('Before') + TABLE + p('After') + '<w:sectPr/>'));
  const sessions: DeleteCellsSession[] = [];
  const containers = new Map<Editor, HTMLElement>();
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      author: 'Reviewer',
      modules: [collaborationModule({ session: peer.room.session }), reviewModule()],
    });
    editor.setDeleteCellsChrome({ onRequest: (session) => sessions.push(session) });
    editors.push(editor);
    containers.set(editor, container);
    return editor;
  }) as [Editor, Editor];
  const backspace = (editor: Editor): void => {
    containers
      .get(editor)!
      .querySelector('.docx-pages')!
      .dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
      );
  };
  function converged() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
  }
  return { alice, bob, converged, sessions, backspace };
}

function selectCells(editor: Editor, from: string, to: string): void {
  const at = (text: string) => editor.findMatches(text)[0]!;
  const anchor = at(from);
  const head = at(to);
  editor.surface!.setSelection({
    anchor: { paragraphId: anchor.blockId, offset: 1 },
    head: { paragraphId: head.blockId, offset: 1 },
  });
}

const texts = (editor: Editor) =>
  ['R1C1', 'R2C1', 'R3C1', 'R4C1', 'R1C2', 'R4C2'].filter(
    (text) => editor.findMatches(text).length > 0
  );

describe('Delete cells dialog with a collaborator', () => {
  test('rows deleted from the dialog replicate, and undo restores them on both peers', async () => {
    const { alice, bob, converged, sessions, backspace } = await pair();
    selectCells(alice, 'R1C1', 'R3C1');
    backspace(alice);
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.apply('deleteRows').ok).toBe(true);
    converged();
    expect(texts(bob)).toEqual(['R4C1', 'R4C2']);
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(texts(bob)).toEqual(['R1C1', 'R2C1', 'R3C1', 'R4C1', 'R1C2', 'R4C2']);
  });

  test("a collaborator's deletion of selected cells refuses OK and deletes nothing more", async () => {
    const { alice, bob, converged, sessions, backspace } = await pair();
    selectCells(alice, 'R1C1', 'R3C1');
    backspace(alice);
    selectCells(bob, 'R1C1', 'R2C2');
    expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
    converged();
    const result = sessions[0]!.apply('deleteRows');
    expect(result).toMatchObject({ ok: false, code: 'unsupported' });
    expect(result.ok ? '' : result.reason).toBe('the selected cells changed');
    expect(sessions[0]!.signal.aborted).toBe(false);
    converged();
    expect(texts(alice)).toEqual(['R3C1', 'R4C1', 'R4C2']);
  });

  test('a suggesting peer cannot delete or insert a column, and nothing reaches the other peer', async () => {
    const { alice, bob, converged, sessions, backspace } = await pair();
    const all = ['R1C1', 'R2C1', 'R3C1', 'R4C1', 'R1C2', 'R4C2'];
    expect(alice.setEditingMode('suggesting').ok).toBe(true);
    selectCells(alice, 'R1C1', 'R3C1');
    backspace(alice);
    expect(sessions[0]!.options).toEqual(['deleteRows']);
    expect(sessions[0]!.apply('deleteColumns').ok).toBe(false);
    sessions[0]!.cancel();
    const before = packageFingerprint(bob.surface!.session.currentPackage());
    expect(alice.exec({ type: 'deleteColumn' }).ok).toBe(false);
    expect(alice.exec({ type: 'insertColumn', where: 'left' }).ok).toBe(false);
    expect(alice.exec({ type: 'insertColumn', where: 'right' }).ok).toBe(false);
    converged();
    expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(before);
    expect(texts(bob)).toEqual(all);
    // The peer that edits directly still deletes the column for both.
    selectCells(bob, 'R1C1', 'R3C1');
    expect(bob.exec({ type: 'deleteColumn' }).ok).toBe(true);
    converged();
    expect(texts(alice)).toEqual(['R1C2', 'R4C2']);
  });
});
