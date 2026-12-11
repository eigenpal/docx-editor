/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A selection of whole table cells (`w:tc`, CT_Tc, ECMA-376 Part 1 §17.4.65) follows the
// cells when another participant deletes some of them: it keeps the selected cells that are
// left, or ends when none is left. It never names a cell that no longer exists.
import { afterEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { cellSelectionBetween, type SemanticLayout } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('cell-selection-peer-delete', { offlineEditing: true });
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
  return { alice, bob, converged, pause: peers.pause, resume: peers.resume };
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

const blockText = (editor: Editor, block: unknown): string => {
  const id = (block as { paragraphId?: string } | undefined)?.paragraphId;
  return id ? (editor.getParagraphText(id)?.text ?? '') : '';
};

/** Every body cell with its address and text, in document order. */
function cellsOf(editor: Editor): Placed[] {
  const found: Placed[] = [];
  const layout = editor.surface!.layout() as SemanticLayout;
  for (const fragment of layout.pages[0]!.fragments) {
    if (fragment.kind !== 'table') continue;
    for (const tableRow of fragment.rows) {
      for (const tableCell of tableRow.cells) {
        found.push({
          tableId: fragment.tableId,
          rowId: tableRow.id,
          cellId: tableCell.id,
          rowIndex: tableRow.rowIndex,
          gridColumn: tableCell.gridColumn,
          gridSpan: tableCell.gridSpan,
          text: blockText(editor, tableCell.blocks[0]),
        });
      }
    }
  }
  return found;
}

function selectCells(editor: Editor, from: string, to: string): void {
  const cells = cellsOf(editor);
  const at = (text: string) => cells.find((entry) => entry.text === text)!;
  const selection = cellSelectionBetween(editor.surface!.layout(), at(from), at(to));
  editor.surface!.setCellSelection(selection);
  expect(editor.surface!.state().cellSelection?.cellIds).toHaveLength(4);
}

const selectedTexts = (editor: Editor) => {
  const ids = editor.surface!.state().cellSelection?.cellIds ?? [];
  const byId = new Map(cellsOf(editor).map((entry) => [entry.cellId, entry.text]));
  return ids.map((id) => byId.get(id) ?? `<gone ${id}>`);
};

function putCaretIn(editor: Editor, text: string): void {
  expect(editor.selectMatch(editor.findMatches(text)[0]!).ok).toBe(true);
}

describe('a cell selection after a peer deletes cells', () => {
  test('keeps the selected cells that are left', async () => {
    const { alice, bob, converged } = await pair();
    selectCells(alice, 'a1', 'b2');
    putCaretIn(bob, 'a1');
    expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
    converged();
    expect(selectedTexts(alice)).toEqual(['a2', 'b2']);
    expect(alice.surface!.state().cellSelection?.rows).toEqual({ from: 0, to: 0 });
  });

  test('ends when the peer deletes every selected cell', async () => {
    const { alice, bob, converged } = await pair();
    selectCells(alice, 'a2', 'b3');
    putCaretIn(bob, 'a2');
    expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
    putCaretIn(bob, 'a3');
    expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
    converged();
    expect(alice.surface!.state().cellSelection).toBeNull();
    // Typing goes to a place that still exists, and both editors converge.
    expect(alice.exec({ type: 'insertText', text: 'Z' }).ok).toBe(true);
    converged();
  });

  test('takes the new row number when a peer deletes a row above it', async () => {
    const { alice, bob, converged } = await pair();
    selectCells(alice, 'a2', 'b3');
    putCaretIn(bob, 'a1');
    expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
    converged();
    expect(selectedTexts(alice)).toEqual(['a2', 'b2', 'a3', 'b3']);
    expect(alice.surface!.state().cellSelection?.rows).toEqual({ from: 0, to: 1 });
  });

  test('is remapped when a row deleted while offline arrives on reconnect', async () => {
    const { alice, bob, converged, pause, resume } = await pair();
    pause();
    selectCells(alice, 'a1', 'b2');
    putCaretIn(bob, 'a2');
    expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
    resume();
    converged();
    expect(selectedTexts(alice)).toEqual(['a1', 'b1']);
    expect(alice.surface!.state().cellSelection?.rows).toEqual({ from: 0, to: 0 });
  });
});

test('a keyboard-selected cell follows a row deletion on reconnect', async () => {
  const { alice, bob, converged, pause, resume } = await pair();
  putCaretIn(alice, 'a2');
  alice.surface!.navigate('lineEnd', true);
  expect(selectedTexts(alice)).toEqual(['a2']);
  pause();
  putCaretIn(bob, 'b2');
  expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
  resume();
  converged();
  expect(alice.surface!.state().cellSelection).toBeNull();
});
