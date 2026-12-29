/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A shared undo of an edit made from selected table cells (`w:tc`, CT_Tc, ECMA-376 Part 1
// §17.4.65) selects those cells again, also when another participant edited other cells
// between the edit and its undo. The peer's edit stays, and both editors converge.
import { recordsOf } from './room-records-support.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import { interruptUndo } from './history-interruption.ts';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { cellSelectionBetween, type SemanticLayout } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('cell-selection-undo', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
  harness.cleanup();
});

const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const row = (...texts: string[]) => `<w:tr>${texts.map(cell).join('')}</w:tr>`;

async function pair() {
  const peers = await harness.pair(
    zipDocument(
      '<w:p><w:r><w:t>Before</w:t></w:r></w:p>' +
        '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
        row('a1', 'b1') +
        row('a2', 'b2') +
        row('a3', 'b3') +
        '</w:tbl><w:p><w:r><w:t>After</w:t></w:r></w:p><w:sectPr/>'
    )
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    document.body.append(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  function converged() {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    alice.surface!.layout();
    bob.surface!.layout();
    expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(
      packageFingerprint(alice.surface!.session.currentPackage())
    );
  }
  return { alice, bob, converged, owner: peers.alice };
}

interface Placed {
  readonly tableId: string;
  readonly rowId: string;
  readonly cellId: string;
  readonly rowIndex: number;
  readonly gridColumn: number;
  readonly gridSpan: number;
  readonly text: string;
}

/** Every body cell with its address and text, in document order. */
function cellsOf(editor: Editor): Placed[] {
  const found: Placed[] = [];
  const layout = editor.surface!.layout() as SemanticLayout;
  for (const fragment of layout.pages[0]!.fragments) {
    if (fragment.kind !== 'table') continue;
    for (const tableRow of fragment.rows) {
      for (const tableCell of tableRow.cells) {
        const id = (tableCell.blocks[0] as { paragraphId?: string } | undefined)?.paragraphId;
        found.push({
          tableId: fragment.tableId,
          rowId: tableRow.id,
          cellId: tableCell.id,
          rowIndex: tableRow.rowIndex,
          gridColumn: tableCell.gridColumn,
          gridSpan: tableCell.gridSpan,
          text: id ? (editor.getParagraphText(id)?.text ?? '') : '',
        });
      }
    }
  }
  return found;
}

function selectCells(editor: Editor, from: string, to: string): void {
  const cells = cellsOf(editor);
  const at = (text: string) => cells.find((entry) => entry.text === text)!;
  editor.surface!.setCellSelection(
    cellSelectionBetween(editor.surface!.layout(), at(from), at(to))
  );
}

/** The selected cells as row and grid column pairs, or null for a text selection. */
const selected = (editor: Editor) => {
  const selection = editor.surface!.state().cellSelection;
  if (!selection) return null;
  const byId = new Map(cellsOf(editor).map((entry) => [entry.cellId, entry]));
  return selection.cellIds.map((id) => {
    const entry = byId.get(id);
    return entry ? `${entry.rowIndex}:${entry.gridColumn}` : `<gone ${id}>`;
  });
};

/** Bob replaces the text of another cell. */
function peerEdits(bob: Editor, text: string): void {
  expect(bob.selectMatch(bob.findMatches(text)[0]!).ok).toBe(true);
  expect(bob.exec({ type: 'insertText', text: 'peer' }).ok).toBe(true);
}

const texts = (editor: Editor) => cellsOf(editor).map((entry) => entry.text);

describe('a shared undo of an edit made from selected cells', () => {
  test('selects the cleared block again after a peer edits another cell', async () => {
    const { alice, bob, converged } = await pair();
    selectCells(alice, 'a1', 'b2');
    alice.surface!.deleteForward();
    converged();
    peerEdits(bob, 'a3');
    converged();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(selected(alice)).toEqual(['0:0', '0:1', '1:0', '1:1']);
    expect(texts(bob)).toEqual(['a1', 'b1', 'a2', 'b2', 'peer', 'b3']);
  });

  test('selects one cleared cell again, not the text in it', async () => {
    const { alice, bob, converged } = await pair();
    selectCells(alice, 'b1', 'b1');
    alice.surface!.deleteForward();
    peerEdits(bob, 'a2');
    converged();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(selected(alice)).toEqual(['0:1']);
    expect(texts(alice)).toEqual(['a1', 'b1', 'peer', 'b2', 'a3', 'b3']);
  });

  test('an interrupted Undo keeps the cell selection for Redo', async () => {
    const { alice, bob, owner, converged } = await pair();
    selectCells(alice, 'b2', 'b2');
    expect(alice.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
    peerEdits(bob, 'a1');
    converged();
    const session = owner.room.session;
    interruptUndo(recordsOf(owner), () => session.undo(), 1);
    expect(session.historySelection?.()?.kind).toBe('cells');
    expect(alice.exec({ type: 'redo' })).toMatchObject({ ok: true, changed: true });
    expect(selected(alice)).toEqual(['1:1']);
    converged();
    expect(texts(alice)[0]).toBe('peer');
  });

  test('a listener cannot Undo the step in delivery or blame a peer', async () => {
    const { alice, owner, converged } = await pair();
    selectCells(alice, 'b2', 'b2');
    let result: unknown;
    let reason: unknown;
    recordsOf(owner).once('update', () => {
      result = alice.exec({ type: 'undo' });
      reason = alice.snapshot().lastRejection;
    });
    expect(alice.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
    converged();
    expect(result).toMatchObject({ ok: true, changed: false });
    expect(reason).toBeNull();
    expect(owner.room.session.canUndo()).toBe(true);
    expect(alice.exec({ type: 'undo' })).toMatchObject({ ok: true, changed: true });
    converged();
  });

  test('keeps one formatted cell selected through undo and redo', async () => {
    const { alice, bob, converged } = await pair();
    selectCells(alice, 'b2', 'b2');
    expect(alice.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
    peerEdits(bob, 'a1');
    converged();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    expect(selected(alice)).toEqual(['1:1']);
    expect(alice.exec({ type: 'redo' }).ok).toBe(true);
    expect(selected(alice)).toEqual(['1:1']);
    converged();
  });

  test('selects the cell again after undo of Delete cells, which rebuilds the cells', async () => {
    const { alice, bob, converged } = await pair();
    selectCells(alice, 'a2', 'a2');
    expect(alice.exec({ type: 'deleteCells', shift: 'left' }).ok).toBe(true);
    peerEdits(bob, 'a3');
    converged();
    expect(alice.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(selected(alice)).toEqual(['1:0']);
    expect(texts(alice)).toEqual(['a1', 'b1', 'a2', 'b2', 'peer', 'b3']);
  });
});
