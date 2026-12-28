/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A large document opens with a long table on its first page. The opening shows the first
// pages of the table before its first layout pass places the later rows. Two collaborating
// editors edit while that pass is still paused: they type in rows on the shown pages, delete
// and insert rows, go offline, undo, and redo. The edits converge, remote carets keep their
// place, the opening ends with the pages of a complete layout, and the result survives save
// and reopen.
//
// The document, from ECMA-376 Part 1:
// - w:body (CT_Body, §17.2.2) starts with w:tbl (CT_Tbl, §17.4.37), then w:p (CT_P, §17.3.1.22).
// - Each w:tr (CT_Row, §17.4.78) holds two w:tc (CT_Tc, §17.4.65).
// - w:tblLayout (CT_TblLayoutType, §17.4.52) is fixed.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor, mountPaginatedSurface } from '@docx-editor.dev/core/editor';
import {
  caretAt,
  type BlockFragmentRecord,
  type SemanticLayout,
} from '@docx-editor.dev/core/layout';
import {
  OPENING_FIRST_SCREEN_PAGES,
  progressiveOpenPending,
} from '../../../../core/src/editor/surface-progressive-open.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('first-page-table-open-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];

// The opening runs its later steps as background tasks (`docx-editor-opening-layout.ts`).
// Hold them, so the edits below arrive while the first pass is still paused.
const held: (() => void)[] = [];
let holding = false;
const view = window as unknown as { scheduler?: unknown };
const originalScheduler = view.scheduler;
view.scheduler = {
  postTask(run: () => void) {
    return new Promise<void>((resolve) => {
      const task = () => {
        run();
        resolve();
      };
      if (holding) held.push(task);
      else setTimeout(task, 0);
    });
  },
};
// A pass pauses when its time is used up. Each read of the clock adds a millisecond while the
// opening is held, so the pass also pauses inside the table on a fast machine.
const readClock = performance.now.bind(performance);
let added = 0;
performance.now = () => readClock() + (holding ? ++added : added);
function release(): void {
  holding = false;
  for (const task of held.splice(0)) setTimeout(task, 0);
}

afterEach(() => {
  release();
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});
process.on('exit', () => {
  view.scheduler = originalScheduler;
  performance.now = readClock;
});

// Include enough rows for the opening to prepare the table in steps.
const ROWS = 256;
const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const table =
  '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
  Array.from(
    { length: ROWS },
    (_, row) => `<w:tr>${cell(`Row ${row} left`)}${cell(`Row ${row} right`)}</w:tr>`
  ).join('') +
  '</w:tbl>';
const later = Array.from(
  { length: 40 },
  (_, index) => `<w:p><w:r><w:t>Paragraph ${index}</w:t></w:r></w:p>`
).join('');

/** A custom XML part that takes the package past the size at which an open lays out in slices. */
function filler(length: number): string {
  const lines: string[] = [];
  for (let line = 1, total = 0; total < length; line += 1) {
    const text = `<l>filler line ${line} carrying a little ordinary sentence text.</l>`;
    lines.push(text);
    total += text.length;
  }
  return `<filler>${lines.join('')}</filler>`;
}

async function until(check: () => boolean, timeoutMs = 60_000): Promise<void> {
  const start = Date.now();
  while (!check()) {
    if (Date.now() - start > timeoutMs) throw new Error('condition not reached in time');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const opened = (editor: Editor) =>
  editor.surface !== null && !progressiveOpenPending(editor.surface);
const bodyTexts = (editor: Editor) =>
  editor.surface!.session.storyText({ kind: 'body' })!.split('\n');

function paragraphStarting(editor: Editor, prefix: string): string {
  const index = bodyTexts(editor).findIndex((text) => text.startsWith(prefix));
  expect(index).toBeGreaterThanOrEqual(0);
  return editor.surface!.session.paragraphIds()[index]!;
}

function place(editor: Editor, paragraphId: string, offset = 0): void {
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset },
  });
}

function shareAwareness(from: Peer, to: Peer): void {
  applyAwarenessUpdate(
    to.awareness,
    encodeAwarenessUpdate(from.awareness, [from.ydoc.clientID]),
    'test'
  );
}

// Save and reopen can change node IDs. Compare the geometry and text of every
// line and cell, including the rows after the visible pages.
function placedBlock(block: BlockFragmentRecord): unknown {
  if (block.kind === 'paragraph') {
    return {
      box: block.box,
      lines: block.lines.map(({ box, spans }) => ({
        box,
        text: spans.map((span) => span.text).join(''),
      })),
    };
  }
  return {
    box: block.box,
    rows: block.rows.map((row) => ({
      box: row.box,
      cells: row.cells.map((cell) => ({ box: cell.box, blocks: cell.blocks.map(placedBlock) })),
    })),
  };
}

function placedPages(layout: SemanticLayout) {
  return layout.pages.map(({ box, fragments }) => ({ box, blocks: fragments.map(placedBlock) }));
}

function viewportHost(): HTMLElement {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { value: 900 });
  const container = document.createElement('div');
  scroller.append(container);
  return container;
}

test('edits on the shown pages of a long first-page table converge while its first pass is paused', async () => {
  const peers = await harness.pair(
    zipDocument(table + later + '<w:sectPr/>', {
      overrides: '<Override PartName="/customXml/item1.xml" ContentType="application/xml"/>',
      extraXml: { 'customXml/item1.xml': filler(560 * 1024) },
    })
  );
  const hosts: HTMLElement[] = [];
  const open = (peer: Peer) => {
    peer.detach();
    const container = viewportHost();
    hosts.push(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  };
  const bob = open(peers.bob);
  await until(() => opened(bob));
  holding = true;
  const alice = open(peers.alice);
  await until(() => alice.surface !== null);
  const sync = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const converged = () => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    expect(bodyTexts(bob)).toEqual(bodyTexts(alice));
  };

  // Alice shows the first pages of the table, and its first pass is still paused.
  expect(progressiveOpenPending(alice.surface!)).toBe(true);
  const shownPages = alice.surface!.layout().pages.length;
  expect(shownPages).toBeGreaterThanOrEqual(OPENING_FIRST_SCREEN_PAGES);
  expect(shownPages).toBeLessThan(bob.surface!.layout().pages.length);
  const shownRow = paragraphStarting(alice, 'Row 10 right');
  expect(caretAt(alice.surface!.layout(), { paragraphId: shownRow, offset: 0 })?.pageIndex).toBe(0);
  const lastRow = paragraphStarting(alice, `Row ${ROWS - 1} left`);
  expect(caretAt(alice.surface!.layout(), { paragraphId: lastRow, offset: 0 })).toBeNull();

  // Alice types in the first row. Bob types in a shown row and deletes a later one.
  place(alice, paragraphStarting(alice, 'Row 0 left'), 0);
  expect(alice.exec({ type: 'insertText', text: 'Alice ' }).ok).toBe(true);
  place(bob, shownRow, 0);
  expect(bob.exec({ type: 'insertText', text: 'Bob ' }).ok).toBe(true);
  place(bob, paragraphStarting(bob, 'Row 200 left'), 1);
  expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
  converged();
  expect(progressiveOpenPending(alice.surface!)).toBe(true);
  // The edits keep the table on Alice's first page.
  const layout = alice.surface!.layout();
  expect(layout.pages[0]!.fragments.some((block) => block.kind === 'table')).toBe(true);
  expect(caretAt(layout, { paragraphId: shownRow, offset: 4 })?.pageIndex).toBe(0);

  // Bob's caret in a shown row has its place on Alice's first page.
  place(bob, shownRow, 3);
  shareAwareness(peers.bob, peers.alice);
  const remote = peers.alice.room.session.remoteSelections();
  expect(remote.map((selection) => selection.head.nodeId)).toContain(shownRow);
  expect(caretAt(alice.surface!.layout(), { paragraphId: shownRow, offset: 3 })?.pageIndex).toBe(0);

  // Offline: Alice types in row 20 while Bob deletes it, and Bob inserts a row near the top.
  const contested = paragraphStarting(alice, 'Row 20 left');
  peers.pause();
  place(alice, contested, 'Row 20 left'.length);
  alice.surface!.type(' offline');
  place(bob, paragraphStarting(bob, 'Row 20 left'), 0);
  expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
  place(bob, paragraphStarting(bob, 'Row 5 left'), 0);
  expect(bob.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
  sync();
  peers.resume();
  converged();
  expect(progressiveOpenPending(alice.surface!)).toBe(true);

  // The opening ends with the same pages on both sides.
  release();
  await until(() => opened(alice));
  converged();
  // A layout that takes long finishes its later pages in the background.
  await until(() => !hosts.some((host) => host.hasAttribute('data-docx-layout-pending')));
  const left = alice.surface!.layout();
  const right = bob.surface!.layout();
  const reference = mountPaginatedSurface(
    document.createElement('div'),
    new Uint8Array(await alice.save())
  );
  if (!reference.ok) throw new Error(reference.reason);
  try {
    const expected = placedPages(reference.surface.layout());
    expect(placedPages(left)).toEqual(expected);
    expect(placedPages(right)).toEqual(expected);
  } finally {
    reference.surface.destroy();
  }
  expect(left.pages.length).toBe(right.pages.length);
  for (const prefix of ['Alice Row 0 left', 'Bob Row 10 right', 'Row 100 left', 'Paragraph 39']) {
    const id = paragraphStarting(alice, prefix);
    const there = caretAt(left, { paragraphId: id, offset: 1 });
    const here = caretAt(right, { paragraphId: id, offset: 1 });
    expect(there).not.toBeNull();
    expect(there!.pageIndex).toBe(here!.pageIndex);
    expect(there!.y).toBe(here!.y);
  }

  // Undo and redo on both sides converge.
  expect(bob.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  converged();

  // Save and reopen keeps the converged document.
  const bytes = new Uint8Array(await alice.save());
  const reopened = createDocxEditor({ container: viewportHost(), document: bytes });
  editors.push(reopened);
  await until(() => opened(reopened));
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(alice.surface!.session.currentPackage())
  );
  expect(bodyTexts(reopened)).toContain('Alice Row 0 left');
  expect(bodyTexts(reopened)).toContain('Bob Row 10 right');
}, 120_000);
