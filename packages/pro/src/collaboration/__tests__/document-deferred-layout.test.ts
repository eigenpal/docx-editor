/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// An edit that moves many pages may finish its later pages in the background. A remote edit
// that arrives during that pass drops it and lays out again, so both participants must still
// converge on the same package and on a cold layout after concurrent edits, undo, and redo.
import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import type { BlockFragmentRecord } from '@docx-editor.dev/core/layout';
import { setDeferredLayoutForTest } from '../../../../core/src/editor/surface-deferred-layout.ts';
import { tableEditPreviewTestRecorder } from '../../../../core/src/layout/table-edit-preview.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('deferred-layout-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
let restoreDeferredLayout: () => void;
beforeEach(() => {
  restoreDeferredLayout = setDeferredLayoutForTest(1, 0);
});
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.parentElement?.remove();
  restoreDeferredLayout();
  harness.cleanup();
});

const PAGE =
  '<w:pgSz w:w="12240" w:h="4000"/>' +
  '<w:pgMar w:top="720" w:bottom="720" w:left="1440" w:right="1440"/>';

function body(): string {
  const parts: string[] = [];
  for (let index = 0; index < 160; index += 1) {
    parts.push(`<w:p><w:r><w:t>Paragraph ${index}</w:t></w:r></w:p>`);
  }
  // Short pages exercise the real background path without thousands of tree nodes.
  return `${parts.join('')}<w:sectPr>${PAGE}</w:sectPr>`;
}

/**
 * The same body with a continuous section break after the third paragraph, so the long
 * section starts on the first sheet (ECMA-376 Part 1 §17.6.22 `w:type`, ST_SectionMark
 * §17.18.77 `continuous`).
 */
function continuousBody(): string {
  const parts: string[] = [];
  for (let index = 0; index < 160; index += 1) {
    const properties = index === 2 ? `<w:pPr><w:sectPr>${PAGE}</w:sectPr></w:pPr>` : '';
    parts.push(`<w:p>${properties}<w:r><w:t>Paragraph ${index}</w:t></w:r></w:p>`);
  }
  return `${parts.join('')}<w:sectPr><w:type w:val="continuous"/>${PAGE}</w:sectPr>`;
}

const TABLE_ROWS = 420;
/** The widest text of its column, in row 300. */
const LONG_CELL = 'wide wide';
/** An AutoFit table (`w:tblLayout`, CT_TblLayoutType, §17.4.52): a longer word moves columns. */
function tableBody(): string {
  const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
  const rows = Array.from(
    { length: TABLE_ROWS },
    (_, row) =>
      `<w:tr>${cell(`a${row}`)}${cell(row === 300 ? LONG_CELL : `b${row}`)}${cell(`c${row}`)}</w:tr>`
  );
  return (
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="900"/><w:gridCol w:w="900"/>' +
    `<w:gridCol w:w="900"/></w:tblGrid>${rows.join('')}</w:tbl><w:p/><w:sectPr>${PAGE}</w:sectPr>`
  );
}

function linesOf(editor: Editor): string {
  const lines = (fragment: BlockFragmentRecord, page: number): string[] =>
    fragment.kind === 'paragraph'
      ? fragment.lines.map(
          (line) => `${page}|${line.spans.map((span) => span.text).join('')}|${line.box.y}`
        )
      : fragment.rows.flatMap((row) =>
          row.cells.flatMap((cell) => [
            `${page}|cell|${cell.box.x}|${cell.box.width}`,
            ...cell.blocks.flatMap((block) => lines(block, page)),
          ])
        );
  return editor
    .surface!.layout()
    .pages.flatMap((page, index) => page.fragments.flatMap((fragment) => lines(fragment, index)))
    .join('\n');
}

function coldLinesOf(editor: Editor): string {
  const cold = createDocxEditor({
    container: document.createElement('div'),
    document: editor.surface!.session.save(),
  });
  try {
    return linesOf(cold);
  } finally {
    cold.destroy();
  }
}

/** A container in a scroll viewport one page tall, so the editor knows which pages show. */
function scrolledContainer(): HTMLElement {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { configurable: true, value: 1000 });
  const container = document.createElement('div');
  containers.push(container);
  scroller.append(container);
  document.body.append(scroller);
  return container;
}

/** Wait for any background pass to publish the cold layout. */
async function settled(editor: Editor, cold: string): Promise<string> {
  const until = Date.now() + 10_000;
  const container = containers[editors.indexOf(editor)]!;
  while (
    Date.now() < until &&
    (container.hasAttribute('data-docx-layout-pending') || linesOf(editor) !== cold)
  ) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return linesOf(editor);
}

async function openPeers(documentBody: string) {
  const peers = await harness.pair(zipDocument(documentBody));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const editor = createDocxEditor({
      container: scrolledContainer(),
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
  const converged = async () => {
    sync();
    const left = alice.surface!.session.currentPackage();
    const right = bob.surface!.session.currentPackage();
    expect(packageFingerprint(right)).toBe(packageFingerprint(left));
    expect(saveReopenDigest(right)).toEqual(saveReopenDigest(left));
    for (const editor of [alice, bob]) {
      const cold = coldLinesOf(editor);
      expect(await settled(editor, cold)).toBe(cold);
      expect(containers[editors.indexOf(editor)]!.hasAttribute('data-docx-layout-pending')).toBe(
        false
      );
    }
  };
  return { alice, bob, sync, converged };
}

async function remoteEditDuringBackgroundPass(documentBody: string): Promise<void> {
  const { alice, bob, sync, converged } = await openPeers(documentBody);
  const split = (editor: Editor, index: number, offset: number) => {
    const paragraphId = editor.surface!.session.paragraphIds()[index]!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset },
    });
    editor.surface!.splitParagraph();
  };

  await converged();
  expect(alice.surface!.layout().pages.length).toBeGreaterThan(12);
  // Alice moves every later page; Bob's edit reaches her before her pass finishes.
  split(alice, 0, 4);
  expect(containers[0]!.hasAttribute('data-docx-layout-pending')).toBe(true);
  const interruptedRevision = alice.surface!.session.packageRevision();
  const pendingChanges = spyOn(containers[0]!, 'toggleAttribute');
  try {
    split(bob, 1, 3);
    sync();
    expect(alice.surface!.session.packageRevision()).toBeGreaterThan(interruptedRevision);
    split(alice, 2, 2);
    // The next edit retires the older pass before any background task runs.
    expect(pendingChanges.mock.calls).toContainEqual(['data-docx-layout-pending', false]);
  } finally {
    pendingChanges.mockRestore();
  }
  sync();
  await converged();

  // Concurrent: Bob deletes a later paragraph's text while Alice moves the pages again.
  split(alice, 0, 2);
  const later = bob.surface!.session.paragraphIds()[80]!;
  const next = bob.surface!.session.paragraphIds()[81]!;
  bob.surface!.setSelection({
    anchor: { paragraphId: later, offset: 0 },
    head: { paragraphId: next, offset: 0 },
  });
  bob.surface!.deleteSelection();
  await converged();

  alice.surface!.undo();
  await converged();
  alice.surface!.redo();
  await converged();
}

test('a remote edit during a background pass still converges on a cold layout', async () => {
  await remoteEditDuringBackgroundPass(body());
}, 60_000);

test('a remote edit during a background pass over a continuous section converges', async () => {
  await remoteEditDuringBackgroundPass(continuousBody());
}, 60_000);

test('a remote edit after the first pages of a long table edit converges', async () => {
  // The first part of this pass ends with the pages near the screen, not after one page.
  restoreDeferredLayout();
  restoreDeferredLayout = setDeferredLayoutForTest(null, 0);
  const { alice, bob, sync, converged } = await openPeers(tableBody());
  await converged();
  /** Scroll to a cell of `row` and put the caret in its text. */
  const edit = (editor: Editor, row: number, column: number, offset: number) => {
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds()[row * 3 + column]!;
    const shows = (block: BlockFragmentRecord): boolean =>
      block.kind === 'paragraph'
        ? block.paragraphId === paragraphId
        : block.rows.some((item) => item.cells.some((cell) => cell.blocks.some(shows)));
    const page = surface.layout().pages.find((item) => item.fragments.some(shows))!;
    const scroller = containers[editors.indexOf(editor)]!.parentElement!;
    scroller.scrollTop = (page.box.y * 96) / 72;
    scroller.dispatchEvent(new Event('scroll'));
    const caret = { paragraphId, offset };
    surface.setSelection({ anchor: caret, head: caret });
  };
  const recorder = tableEditPreviewTestRecorder();
  edit(alice, 300, 1, 5);
  edit(bob, 301, 1, 4);
  alice.surface!.splitParagraph();
  expect(recorder.previews).toBe(1);
  recorder.dispose();
  expect(containers[0]!.hasAttribute('data-docx-layout-pending')).toBe(true);
  // Bob widens the same column before the pass of Alice ends.
  bob.surface!.type('wider still');
  sync();
  await converged();
  // Alice types in the second paragraph of her cell while Bob removes the text of both.
  alice.surface!.type('again ');
  const [first, second] = bob.surface!.session.paragraphIds().slice(300 * 3 + 1);
  bob.surface!.setSelection({
    anchor: { paragraphId: first!, offset: 0 },
    head: { paragraphId: second!, offset: 4 },
  });
  bob.surface!.deleteSelection();
  await converged();
  alice.surface!.undo();
  await converged();
  alice.surface!.redo();
  bob.surface!.undo();
  await converged();
}, 60_000);
