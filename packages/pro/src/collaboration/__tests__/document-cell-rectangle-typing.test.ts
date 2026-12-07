/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Typing and Delete over a cell rectangle (ECMA-376 Part 1, 17.4.65 tc) between an editor and a
// peer: typing replaces the first cell only, Delete clears every cell to one paragraph, and
// both converge with concurrent peer typing, undo, redo, and an offline edit on reconnect.
// Plain paste fills every selected cell with its part of the text grid, and rich paste fills
// each row of cells with one pasted paragraph. A pasted table fills each cell from its source cell.

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import * as Y from 'yjs';
import { Awareness } from 'y-protocols/awareness';
import { createDocumentCollaboration } from '../document-session.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { reviewModule } from '../../review/review-module.ts';
import type { OoxmlNode } from '@docx-editor.dev/core/store';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

let registeredDom = false;
beforeAll(() => {
  if (typeof document !== 'undefined') return;
  GlobalRegistrator.register();
  registeredDom = true;
});
afterAll(() => {
  if (registeredDom) GlobalRegistrator.unregister();
});

const DOCUMENT_ID = 'cell-rectangle-typing-room';
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (...texts: string[]) => `<w:tc>${texts.map(p).join('')}</w:tc>`;
const TABLE_DOCX = zipDocument(
  p('before') +
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
    `<w:tr>${cell('A1', 'A1b')}${cell('B1', 'B1b')}</w:tr>` +
    `<w:tr>${cell('A2')}${cell('B2')}</w:tr>` +
    `<w:tr>${cell('A3')}${cell('B3')}</w:tr></w:tbl>` +
    p('after') +
    '<w:sectPr/>'
);

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function editorWithPeer() {
  const { createDocxEditor } = await import('@docx-editor.dev/core/editor');
  const { selectCellRectangle } =
    await import('../../../../core/src/editor/__tests__/paginated-surface-fixtures.ts');
  const harness = createPeerHarness(DOCUMENT_ID);
  const ydoc = new Y.Doc();
  const awareness = new Awareness(ydoc);
  const room = await createDocumentCollaboration({
    ydoc,
    awareness,
    documentId: DOCUMENT_ID,
    identity: { actorId: 'editor-user', name: 'Editor user' },
    bootstrap: { kind: 'create', document: TABLE_DOCX },
  });
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({
    container,
    document: room.document,
    author: 'Editor user',
    modules: [collaborationModule({ session: room.session }), reviewModule()],
  });
  const peer = await harness.join({ ydoc } as unknown as Peer, 'peer');

  // A relay that can go offline: updates queue while paused and flush on reconnect.
  let online = true;
  const queued: [Y.Doc, Uint8Array][] = [];
  const forward = (target: Y.Doc) => (update: Uint8Array, origin: unknown) => {
    if (origin === 'relay') return;
    if (online) Y.applyUpdate(target, update, 'relay');
    else queued.push([target, update]);
  };
  ydoc.on('update', forward(peer.ydoc));
  peer.ydoc.on('update', forward(ydoc));

  const surface = editor.surface!;
  /** Each cell of the peer's table as its paragraph texts joined by `+`, row by row. */
  const peerCells = () => {
    const pkg = harness.packageOf(peer);
    const rows: string[][] = [];
    walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node: OoxmlNode) => {
      if (node.kind === 'tableRow') {
        rows.push(
          node.children
            .filter((child) => child.kind === 'tableCell')
            .map((child) =>
              child.kind === 'tableCell'
                ? child.children
                    .filter((block) => block.kind === 'paragraph')
                    .map(nodeText)
                    .join('+')
                : ''
            )
        );
      }
    });
    return rows;
  };
  const peerParagraph = (text: string) => {
    let id = '';
    const pkg = harness.packageOf(peer);
    walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node) => {
      if (!id && node.kind === 'paragraph' && nodeText(node) === text) id = node.id;
    });
    return id;
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const observer = () => harness.join({ ydoc } as unknown as Peer, 'observer');
  const selectTopTwoRows = () =>
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 1 });
  const selectFirstColumn = () =>
    selectCellRectangle(surface, { row: 0, column: 0 }, { row: 1, column: 0 });

  cleanups.push(() => {
    editor.destroy();
    container.remove();
    harness.cleanup();
    room.destroy();
    ydoc.destroy();
  });
  return {
    surface,
    peer,
    harness,
    peerCells,
    peerParagraph,
    settle,
    observer,
    selectTopTwoRows,
    selectFirstColumn,
    offline() {
      online = false;
    },
    reconnect() {
      online = true;
      for (const [target, update] of queued.splice(0)) Y.applyUpdate(target, update, 'relay');
    },
  };
}

describe('typing over a cell rectangle with a peer', () => {
  test('the peer sees only the first cell replaced, and undo and redo follow', async () => {
    const ctx = await editorWithPeer();
    ctx.selectTopTwoRows();
    ctx.surface.type('MK');
    await ctx.settle();
    expect(ctx.peerCells()).toEqual([
      ['MK', 'B1+B1b'],
      ['A2', 'B2'],
      ['A3', 'B3'],
    ]);
    ctx.surface.undo();
    await ctx.settle();
    expect(ctx.peerCells()).toEqual([
      ['A1+A1b', 'B1+B1b'],
      ['A2', 'B2'],
      ['A3', 'B3'],
    ]);
    ctx.surface.redo();
    await ctx.settle();
    expect(ctx.peerCells()[0]).toEqual(['MK', 'B1+B1b']);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });

  test('an offline replacement converges with peer typing in the first cell and in a kept cell', async () => {
    const ctx = await editorWithPeer();
    const joined = ctx.peerParagraph('A1b');
    const kept = ctx.peerParagraph('B2');
    ctx.offline();
    ctx.selectTopTwoRows();
    ctx.surface.type('MK');
    ctx.harness.apply(ctx.peer, [
      { op: 'insertText', paragraphId: joined, offset: 3, text: '-p' },
      { op: 'insertText', paragraphId: kept, offset: 2, text: '-q' },
    ]);
    ctx.reconnect();
    await ctx.settle();
    // The cleared cell holds the replacement only: text the peer typed into a paragraph the
    // replacement removed goes with that paragraph, as it does for a text selection over the
    // same paragraphs. The kept cell keeps the peer's edit.
    expect(ctx.peerCells()).toEqual([
      ['MK', 'B1+B1b'],
      ['A2', 'B2-q'],
      ['A3', 'B3'],
    ]);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });
});

describe('Delete over a cell rectangle with a peer', () => {
  test('every selected cell keeps one empty paragraph on both replicas', async () => {
    const ctx = await editorWithPeer();
    ctx.selectTopTwoRows();
    ctx.surface.deleteForward();
    await ctx.settle();
    expect(ctx.peerCells()).toEqual([
      ['', ''],
      ['', ''],
      ['A3', 'B3'],
    ]);
    ctx.surface.undo();
    await ctx.settle();
    expect(ctx.peerCells()[0]).toEqual(['A1+A1b', 'B1+B1b']);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });

  test('a Delete while the peer types in a joined paragraph converges', async () => {
    const ctx = await editorWithPeer();
    const typed = ctx.peerParagraph('B1b');
    ctx.offline();
    ctx.selectTopTwoRows();
    ctx.surface.deleteForward();
    ctx.harness.apply(ctx.peer, [{ op: 'insertText', paragraphId: typed, offset: 3, text: '!' }]);
    ctx.reconnect();
    await ctx.settle();
    expect(ctx.peerCells()[2]).toEqual(['A3', 'B3']);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });
});

describe('plain paste over a cell rectangle with a peer', () => {
  test('the peer sees the grid in every selected cell, and undo and redo follow', async () => {
    const ctx = await editorWithPeer();
    ctx.selectTopTwoRows();
    ctx.surface.insertPlainText('a\tb\nc\td');
    await ctx.settle();
    expect(ctx.peerCells()).toEqual([
      ['a', 'b'],
      ['c', 'd'],
      ['A3', 'B3'],
    ]);
    ctx.surface.undo();
    await ctx.settle();
    expect(ctx.peerCells()[0]).toEqual(['A1+A1b', 'B1+B1b']);
    ctx.surface.redo();
    await ctx.settle();
    expect(ctx.peerCells()[1]).toEqual(['c', 'd']);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });

  test('an offline paste converges with peer typing in a pasted cell and outside', async () => {
    const ctx = await editorWithPeer();
    const pasted = ctx.peerParagraph('B2');
    const outside = ctx.peerParagraph('A3');
    ctx.offline();
    ctx.selectTopTwoRows();
    ctx.surface.insertPlainText('PS');
    ctx.harness.apply(ctx.peer, [
      { op: 'insertText', paragraphId: pasted, offset: 2, text: '-p' },
      { op: 'insertText', paragraphId: outside, offset: 2, text: '-q' },
    ]);
    ctx.reconnect();
    await ctx.settle();
    expect(ctx.peerCells()[2]).toEqual(['A3-q', 'B3']);
    expect(ctx.peerCells()[0]).toEqual(['PS', 'PS']);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });
});

describe('rich paste over a cell rectangle with a peer', () => {
  test('the peer sees each paragraph in its row of cells, and undo and redo follow', async () => {
    const ctx = await editorWithPeer();
    ctx.selectTopTwoRows();
    expect(ctx.surface.pasteRich('R1\nR2', '<p><b>R1</b></p><p><i>R2</i></p>')).toBe(true);
    await ctx.settle();
    expect(ctx.peerCells()).toEqual([
      ['R1', 'R1'],
      ['R2', 'R2'],
      ['A3', 'B3'],
    ]);
    ctx.surface.undo();
    await ctx.settle();
    expect(ctx.peerCells()[0]).toEqual(['A1+A1b', 'B1+B1b']);
    ctx.surface.redo();
    await ctx.settle();
    expect(ctx.peerCells()[1]).toEqual(['R2', 'R2']);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });

  test('an offline rich paste converges with peer typing in a pasted cell', async () => {
    const ctx = await editorWithPeer();
    const pasted = ctx.peerParagraph('B2');
    ctx.offline();
    ctx.selectTopTwoRows();
    ctx.surface.pasteRich('RB', '<p><b>RB</b></p>');
    ctx.harness.apply(ctx.peer, [{ op: 'insertText', paragraphId: pasted, offset: 2, text: '-p' }]);
    ctx.reconnect();
    await ctx.settle();
    expect(ctx.peerCells()[0]).toEqual(['RB', 'RB']);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });
});

describe('tab-separated rich paste over a cell rectangle with a peer', () => {
  // Each tab character (`w:tab`, §17.3.3.32) starts the next column, as in plain text.
  const TAB = '<span style="white-space:pre;mso-tab-count:1">\t</span>';
  const GRID_HTML = `<p><b>a</b>${TAB}b</p><p>c${TAB}<i>d</i></p>`;

  test('the peer sees one part per cell, and undo and redo follow', async () => {
    const ctx = await editorWithPeer();
    ctx.selectTopTwoRows();
    expect(ctx.surface.pasteRich('a\tb\nc\td', GRID_HTML)).toBe(true);
    await ctx.settle();
    expect(ctx.peerCells()).toEqual([
      ['a', 'b'],
      ['c', 'd'],
      ['A3', 'B3'],
    ]);
    ctx.surface.undo();
    await ctx.settle();
    expect(ctx.peerCells()[0]).toEqual(['A1+A1b', 'B1+B1b']);
    ctx.surface.redo();
    await ctx.settle();
    expect(ctx.peerCells()[1]).toEqual(['c', 'd']);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });

  test('an offline paste converges with peer typing in a pasted cell and outside', async () => {
    const ctx = await editorWithPeer();
    const pasted = ctx.peerParagraph('B2');
    const outside = ctx.peerParagraph('A3');
    ctx.offline();
    ctx.selectTopTwoRows();
    ctx.surface.pasteRich('a\tb\nc\td', GRID_HTML);
    ctx.harness.apply(ctx.peer, [
      { op: 'insertText', paragraphId: pasted, offset: 2, text: '-p' },
      { op: 'insertText', paragraphId: outside, offset: 2, text: '-q' },
    ]);
    ctx.reconnect();
    await ctx.settle();
    expect(ctx.peerCells()[0]).toEqual(['a', 'b']);
    expect(ctx.peerCells()[2]).toEqual(['A3-q', 'B3']);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });
});

describe('table paste over a cell rectangle with a peer', () => {
  const TABLE_HTML =
    '<table><tr><td><b>S1</b></td><td><i>S2</i></td></tr>' +
    '<tr><td><p>P1</p><p>P2</p></td><td>S4</td></tr></table>';

  test('the peer sees each source cell in its target cell, and undo and redo follow', async () => {
    const ctx = await editorWithPeer();
    ctx.selectFirstColumn();
    expect(ctx.surface.pasteRich('S1\tS2\nP1 P2\tS4', TABLE_HTML)).toBe(true);
    await ctx.settle();
    // A partial rectangle (the first column of two rows): whole rows take another rule.
    expect(ctx.peerCells()).toEqual([
      ['S1', 'B1+B1b'],
      ['P1+P2', 'B2'],
      ['A3', 'B3'],
    ]);
    ctx.surface.undo();
    await ctx.settle();
    expect(ctx.peerCells()[0]).toEqual(['A1+A1b', 'B1+B1b']);
    ctx.surface.redo();
    await ctx.settle();
    expect(ctx.peerCells()[1]).toEqual(['P1+P2', 'B2']);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });

  test('an offline table paste converges with peer typing in a pasted cell', async () => {
    const ctx = await editorWithPeer();
    const pasted = ctx.peerParagraph('A2');
    ctx.offline();
    ctx.selectFirstColumn();
    ctx.surface.pasteRich('S1\tS2\nP1 P2\tS4', TABLE_HTML);
    ctx.harness.apply(ctx.peer, [{ op: 'insertText', paragraphId: pasted, offset: 2, text: '-p' }]);
    ctx.reconnect();
    await ctx.settle();
    expect(ctx.peerCells()[0]).toEqual(['S1', 'B1+B1b']);
    ctx.harness.expectConverged(ctx.peer, await ctx.observer());
  });
});
