/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A refused copy or cut of table cells (w:tc, CT_Tc, ECMA-376 Part 1 §17.4.65) writes no shared
// data and keeps the cells selected in both editors, also while another participant edits them.
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import * as Y from 'yjs';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { cellSelectionBetween, type SemanticLayout } from '@docx-editor.dev/core/layout';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('refused-cell-clipboard', { offlineEditing: true });
/** These sessions refuse every edit while they are disconnected. */
const pausing = createPeerHarness('refused-cell-clipboard-pausing', { offlineEditing: false });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const hosts = new Map<Editor, HTMLElement>();
/** What the commands write. The system clipboard is not used. */
let written: string[] = [];
let restoreClipboard = () => {};
beforeEach(() => {
  written = [];
  const original = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
  const writeText = (text: string) => {
    written.push(text);
    return Promise.resolve();
  };
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  restoreClipboard = () => {
    if (original) Object.defineProperty(navigator, 'clipboard', original);
    else Reflect.deleteProperty(navigator, 'clipboard');
  };
});
afterEach(() => {
  restoreClipboard();
  for (const editor of editors.splice(0)) editor.destroy();
  hosts.clear();
  document.body.replaceChildren();
  harness.cleanup();
  pausing.cleanup();
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content: string) => `<w:p>${content}</w:p>`;
const row = (...cells: string[]) =>
  `<w:tr>${cells.map((content) => `<w:tc>${content}</w:tc>`).join('')}</w:tr>`;
/** An embedded object (w:object, CT_Object, §17.3.3.19). Its parts cannot travel in a copy. */
const OBJECT = p(
  run('a1') +
    '<w:r><w:object w:dxaOrig="2000" w:dyaOrig="570"><v:shape xmlns:v="urn:schemas-microsoft-com:vml" ' +
    'id="s1" type="#_x0000_t75" style="width:20pt;height:10pt"/></w:object></w:r>'
);
/** A control whose content cannot change (w:lock, CT_Lock, §17.5.2.23). A copy can hold it. */
const LOCKED =
  p(run('a1')) +
  '<w:sdt><w:sdtPr><w:id w:val="7"/><w:lock w:val="sdtContentLocked"/></w:sdtPr>' +
  `<w:sdtContent>${p(run('Locked'))}</w:sdtContent></w:sdt>${p(run('Free'))}`;

function open(container: HTMLElement, source: Peer | Uint8Array): Editor {
  document.body.append(container);
  const editor =
    source instanceof Uint8Array
      ? createDocxEditor({ container, document: source })
      : createDocxEditor({
          container,
          document: source.room.document,
          modules: [collaborationModule({ session: source.room.session })],
        });
  editors.push(editor);
  hosts.set(editor, container);
  return editor;
}

async function pair(first: string, room = harness) {
  const peers = await room.pair(
    zipDocument(
      p(run('Before')) +
        `<w:tbl><w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(3)}</w:tblGrid>` +
        row(first, p(run('b1')), p(run('c1'))) +
        row(p(run('a2')), p(run('b2')), p(run('c2'))) +
        row(p(run('a3')), p(run('b3')), p(run('c3'))) +
        `</w:tbl>${p(run('After'))}<w:sectPr/>`
    )
  );
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    return open(document.createElement('div'), peer);
  }) as [Editor, Editor];
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const converged = () => {
    flush();
    alice.surface!.layout();
    bob.surface!.layout();
    const print = packageFingerprint(alice.surface!.session.currentPackage());
    expect(packageFingerprint(bob.surface!.session.currentPackage())).toBe(print);
    return print;
  };
  /** What Bob's editor shows of Alice's selection. The harness relays only the document. */
  const seen = () => {
    const { awareness, ydoc } = peers.alice;
    applyAwarenessUpdate(
      peers.bob.awareness,
      encodeAwarenessUpdate(awareness, [ydoc.clientID]),
      'test'
    );
    return peers.bob.room.session.remoteSelections();
  };
  const state = () => Buffer.from(Y.encodeStateAsUpdate(peers.alice.ydoc)).toString('base64');
  return { peers, alice, bob, flush, converged, seen, state };
}

/** Type in the paragraph that holds `text`. */
function typeAt(editor: Editor, text: string, typed: string): void {
  expect(editor.selectMatch(editor.findMatches(text)[0]!).ok).toBe(true);
  expect(editor.exec({ type: 'insertText', text: typed }).ok).toBe(true);
}

const highlights = (editor: Editor) =>
  hosts.get(editor)!.querySelectorAll('.docx-cell-selection-rect').length;

/** Save, open the file again, and check that both hold the same document. */
async function reopen(editor: Editor): Promise<Editor> {
  const reopened = open(document.createElement('div'), new Uint8Array(await editor.save()));
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(editor.surface!.session.currentPackage())
  );
  return reopened;
}

/** Select the cells of the first `rows` rows, from column 0 to `last`. */
function selectCells(editor: Editor, last: number, rows = 1): readonly string[] {
  const layout = editor.surface!.layout() as SemanticLayout;
  const table = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'table')!;
  if (table.kind !== 'table') throw new Error('no table');
  const at = (index: number, column: number) => {
    const { id, cells, rowIndex } = table.rows[index]!;
    const { id: cellId, gridColumn, gridSpan } = cells[column]!;
    return { tableId: table.tableId, rowId: id, cellId, rowIndex, gridColumn, gridSpan };
  };
  editor.surface!.setCellSelection(cellSelectionBetween(layout, at(0, 0), at(rows - 1, last)));
  const ids = editor.surface!.state().cellSelection!.cellIds;
  expect(ids).toHaveLength((last + 1) * rows);
  return ids;
}

/** Send a clipboard event that holds its own data. The system clipboard is not used. */
function transfer(editor: Editor, type: 'copy' | 'cut'): ReadonlyMap<string, string> {
  const data = new Map<string, string>();
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', {
    value: { setData: (kind: string, value: string) => data.set(kind, value) },
  });
  hosts.get(editor)!.querySelector('.docx-pages')!.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  return data;
}

for (const [name, first, type, last, reason] of [
  ['copy of two cells with an object', OBJECT, 'copy', 1, 'unsupported-content'],
  ['cut of two cells with an object', OBJECT, 'cut', 1, 'unsupported-content'],
  ['cut of a row with an object', OBJECT, 'cut', 2, 'unsupported-content'],
  ['cut of two cells with locked content', LOCKED, 'cut', 1, 'this content is locked'],
] as const)
  test(`a refused ${name} keeps the cells while a peer types in them`, async () => {
    const { peers, alice, bob, flush, converged, seen, state } = await pair(first);
    const surface = alice.surface!;
    const cells = selectCells(alice, last);
    converged();
    const [shown] = seen();
    expect(shown?.kind).toBe('cells');
    // The end of the selection moves with the text that the peer types there.
    const sameCells = [
      { kind: 'cells', anchor: shown!.anchor, head: { nodeId: shown!.head.nodeId } },
    ];
    const before = state();

    peers.pause();
    typeAt(bob, 'b1', 'peer');
    const data = transfer(alice, type);
    flush();
    expect(surface.state().lastRejection).toBe(reason);
    if (reason === 'unsupported-content') expect(data.size).toBe(0);
    // The refusal writes no shared data and no history.
    expect(state()).toBe(before);
    expect(surface.session.canUndo()).toBe(false);
    expect(surface.state().cellSelection?.cellIds).toEqual(cells);
    expect(seen()).toMatchObject(sameCells);

    peers.resume();
    const edited = converged();
    expect(surface.state().cellSelection?.cellIds).toEqual(cells);
    expect(seen()).toMatchObject(sameCells);
    expect(alice.findMatches('peer')).toHaveLength(1);

    if (first === OBJECT) {
      surface.deleteSelection();
      converged();
      expect(bob.findMatches('peer')).toHaveLength(0);
      expect(bob.findMatches('a1')).toHaveLength(0);
      surface.undo();
      expect(converged()).toBe(edited);
      surface.redo();
      converged();
      expect(bob.findMatches('peer')).toHaveLength(0);
      surface.undo();
      converged();
    }
    expect((await reopen(alice)).findMatches('peer')).toHaveLength(1);
  });

const cutBy = {
  'cut event': (editor: Editor) => transfer(editor, 'cut').get('text/plain'),
  'cut command': (editor: Editor) => {
    const count = written.length;
    editor.exec({ type: 'cut' });
    return written[count];
  },
};

for (const route of ['cut event', 'cut command'] as const)
  for (const [name, last, rows] of [
    ['two cells', 1, 1],
    ['a whole row', 2, 1],
    ['two whole rows', 2, 2],
  ] as const)
    test(`a ${route} of ${name} waits for the connection and keeps the cells`, async () => {
      const { peers, alice, bob, flush, converged, seen, state } = await pair(
        p(run('a1')),
        pausing
      );
      const surface = alice.surface!;
      const whole = last === 2;
      const cells = selectCells(alice, last, rows);
      converged();
      const before = state();
      const count = highlights(alice);
      expect(count).toBe(cells.length);

      peers.pause();
      peers.alice.room.session.setTransportStatus('disconnected', 'transport-disconnected', 'test');
      typeAt(bob, 'b1', 'peer');
      const refused = cutBy[route](alice);
      flush();
      expect(surface.state().lastRejection).toBe('collaboration-session-not-ready');
      // The cut of whole rows is not a copy when the rows stay.
      if (whole) expect(refused).toBeUndefined();
      expect(state()).toBe(before);
      expect(surface.session.canUndo()).toBe(false);
      expect(alice.findMatches('a1')).toHaveLength(1);
      expect(surface.state().cellSelection?.cellIds).toEqual(cells);
      expect(highlights(alice)).toBe(count);

      peers.alice.room.session.setTransportStatus('ready');
      peers.resume();
      const edited = converged();
      expect(alice.findMatches('peer')).toHaveLength(1);
      expect(surface.state().cellSelection?.cellIds).toEqual(cells);
      expect(seen()).toMatchObject([{ kind: 'cells' }]);

      // The same cut now lands, with the text that the peer typed.
      expect(cutBy[route](alice)).toContain('a1\tpeer');
      converged();
      expect(surface.state().cellSelection).toBeNull();
      expect(highlights(alice)).toBe(0);
      expect(seen().filter((selection) => selection.kind === 'cells')).toEqual([]);
      expect(bob.findMatches('a1')).toHaveLength(0);
      expect(bob.findMatches('c1')).toHaveLength(whole ? 0 : 1);
      expect(bob.findMatches('a2')).toHaveLength(rows === 2 ? 0 : 1);
      expect(bob.findMatches('a3')).toHaveLength(1);
      surface.undo();
      expect(converged()).toBe(edited);
      const reopened = await reopen(alice);
      for (const text of ['a1', 'peer', 'c1', 'a2']) {
        expect(reopened.findMatches(text)).toHaveLength(1);
      }
    });

test('a refused cut keeps only the cells that another participant leaves', async () => {
  const { peers, alice, bob, flush, converged, seen } = await pair(p(run('a1')), pausing);
  const cells = selectCells(alice, 2, 2);
  converged();
  peers.pause();
  peers.alice.room.session.setTransportStatus('disconnected', 'transport-disconnected', 'test');
  expect(bob.selectMatch(bob.findMatches('a1')[0]!).ok).toBe(true);
  expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
  expect(transfer(alice, 'cut').size).toBe(0);
  flush();
  expect(alice.surface!.state().cellSelection?.cellIds).toEqual(cells);

  peers.alice.room.session.setTransportStatus('ready');
  peers.resume();
  converged();
  expect(alice.surface!.state().cellSelection?.cellIds).toEqual(cells.slice(3));
  expect(seen()).toMatchObject([{ kind: 'cells' }]);
  expect(transfer(alice, 'cut').get('text/plain')).toBe('a2\tb2\tc2');
  converged();
  expect(bob.findMatches('a2')).toHaveLength(0);
  expect((await reopen(bob)).findMatches('a3')).toHaveLength(1);
});

test('a cut of a whole row lands offline when the session allows it', async () => {
  const { peers, alice, bob, converged } = await pair(p(run('a1')));
  selectCells(alice, 2);
  const before = converged();
  peers.pause();
  peers.alice.room.session.setTransportStatus('disconnected', 'transport-disconnected', 'test');
  typeAt(bob, 'b2', 'peer');
  expect(transfer(alice, 'cut').get('text/plain')).toBe('a1\tb1\tc1');
  expect(alice.surface!.state().cellSelection).toBeNull();
  expect(alice.surface!.state().lastRejection).toBeNull();

  peers.alice.room.session.setTransportStatus('ready');
  peers.resume();
  expect(converged()).not.toBe(before);
  expect(bob.findMatches('a1')).toHaveLength(0);
  expect(alice.findMatches('peer')).toHaveLength(1);
  alice.surface!.undo();
  converged();
  const reopened = await reopen(bob);
  for (const text of ['a1', 'b1', 'c1', 'peer']) {
    expect(reopened.findMatches(text)).toHaveLength(1);
  }
});
