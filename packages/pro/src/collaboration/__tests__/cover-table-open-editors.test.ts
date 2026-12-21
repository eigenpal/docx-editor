/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A large document opens with a short cover, a page break, and a long table. Its opening layout
// and first font request can stop before the table. Two collaborating editors edit while one of
// them still lays out its opening: one edits the cover, the other inserts and deletes in the
// table. The edits converge, undo, redo, reconnect, show remote carets, and survive save and
// reopen. The first font request and layout both stop before the table.
//
// The document, from ECMA-376 Part 1:
// - w:body (CT_Body, §17.2.2) holds w:p (CT_P, §17.3.1.22) and w:tbl (CT_Tbl, §17.4.37).
// - The cover ends with w:br (CT_Br, §17.3.3.1) whose w:type is "page" (ST_BrType, §17.18.4).
// - Each w:tr (CT_Row, §17.4.78) holds two w:tc (CT_Tc, §17.4.65).
// - w:rFonts (CT_Fonts, §17.3.2.26) names a face for the cover and one for the table.
import { afterEach, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { applyAwarenessUpdate, encodeAwarenessUpdate } from 'y-protocols/awareness';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { caretAt } from '@docx-editor.dev/core/layout';
import { progressiveOpenPending } from '../../../../core/src/editor/surface-progressive-open.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const harness = createPeerHarness('cover-table-open-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  harness.cleanup();
});

// Keep the full layout but let the surface paint only the visible page range.
function viewportHost() {
  const scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { value: 900 });
  const container = document.createElement('div');
  scroller.append(container);
  return container;
}

function expectWindowedPaint(container: HTMLElement) {
  const painted = container.querySelectorAll('.docx-page[data-materialized="true"]');
  expect(painted.length).toBeGreaterThan(0);
  expect(painted.length).toBeLessThan(container.querySelectorAll('.docx-page').length);
}

const COVER_FACE = 'Cover Face';
const TABLE_FACE = 'Table Face';
const HELD_FACE = 'Held Face';
const ROWS = 120;
const LATER_PARAGRAPHS = 200;
/** The later paragraph with the held face: in a later slice on every opening path. */
const HELD_AT = 120;

const run = (text: string, face: string) =>
  `<w:r><w:rPr><w:rFonts w:ascii="${face}" w:hAnsi="${face}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const cover =
  `<w:p>${run('Cover title', COVER_FACE)}</w:p>` +
  `<w:p>${run('Prepared for review', COVER_FACE)}<w:r><w:br w:type="page"/></w:r></w:p>`;
const cell = (text: string) => `<w:tc><w:p>${run(text, TABLE_FACE)}</w:p></w:tc>`;
const table =
  '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
  Array.from(
    { length: ROWS },
    (_, row) => `<w:tr>${cell(`Row ${row} left`)}${cell(`Row ${row} right`)}</w:tr>`
  ).join('') +
  '</w:tbl>';
/** About 1,100 characters, so the paragraphs after the table need several opening slices. */
const SENTENCES = ' with a little ordinary sentence text to fill the body.'.repeat(20);
const later = Array.from({ length: LATER_PARAGRAPHS }, (_, index) =>
  index === HELD_AT
    ? `<w:p>${run(`Held paragraph ${index}`, HELD_FACE)}</w:p>`
    : `<w:p><w:r><w:t>Paragraph ${index}${SENTENCES}</w:t></w:r></w:p>`
).join('');
const BODY = cover + table + later + '<w:sectPr/>';

/**
 * About `length` characters of a custom XML part. With the body it passes the content size
 * (512 KiB) at which an open prepares in steps and lays out in slices. A part outside the body
 * costs no layout.
 */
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

/** One font request of Alice's, and whether her surface was mounted and still opening. */
type Asked = { families: readonly string[]; mounted: boolean; opening: boolean };

/**
 * Hold Alice's opening at her first font request after the mount that names the table face or
 * the held face. A request before the mount is never held: the mount waits for it. When the
 * first request stops before the table, the hold comes before her table lays out. When the
 * first request includes the table, the hold comes at the held face, after the table.
 */
function holdAfterMount() {
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  let held = false;
  return {
    started: started.promise,
    release: resume.resolve,
    hold: async (entry: Asked) => {
      if (held || !entry.mounted || !entry.opening) return;
      if (!entry.families.includes(TABLE_FACE) && !entry.families.includes(HELD_FACE)) return;
      held = true;
      started.resolve();
      await resume.promise;
    },
  };
}

const opened = (editor: Editor) =>
  editor.surface !== null && !progressiveOpenPending(editor.surface);

/** The id of the first paragraph whose text starts with `prefix`. */
function paragraphStarting(editor: Editor, prefix: string): string {
  const session = editor.surface!.session;
  const ids = session.paragraphIds();
  const texts = session.storyText({ kind: 'body' })!.split('\n');
  const index = texts.findIndex((text) => text.startsWith(prefix));
  expect(index).toBeGreaterThanOrEqual(0);
  return ids[index]!;
}

function place(editor: Editor, paragraphId: string, offset = 0, end = offset): void {
  editor.surface!.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset: end },
  });
}

function bodyTexts(editor: Editor): string[] {
  return editor.surface!.session.storyText({ kind: 'body' })!.split('\n');
}

/** Whether `editor`'s published layout places a caret in `paragraphId`. */
function laidOut(editor: Editor, paragraphId: string): boolean {
  return caretAt(editor.surface!.layout(), { paragraphId, offset: 0 }) !== null;
}

/** Give `to` the awareness state of `from`, as the provider does. */
function shareAwareness(from: Peer, to: Peer): void {
  applyAwarenessUpdate(
    to.awareness,
    encodeAwarenessUpdate(from.awareness, [from.ydoc.clientID]),
    'test'
  );
}

/**
 * Alice and Bob open BODY in collaborating editors. Bob's opening ends before Alice's begins:
 * a surface still opening refuses a deletion past the blocks it laid out. Alice's font resolver
 * records each request and waits for `hold`.
 */
async function openPair(hold: (entry: Asked) => Promise<void>) {
  const peers = await harness.pair(
    zipDocument(BODY, {
      overrides: '<Override PartName="/customXml/item1.xml" ContentType="application/xml"/>',
      extraXml: { 'customXml/item1.xml': filler(300 * 1024) },
    })
  );
  const asked: Asked[] = [];
  const containers: HTMLElement[] = [];
  const open = (peer: Peer, fonts: boolean) => {
    peer.detach();
    const container = viewportHost();
    containers.push(container);
    const editor: Editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
      ...(fonts
        ? {
            fonts: async (request: { readonly families: readonly string[] }) => {
              const surface = editor.surface;
              const entry: Asked = {
                families: [...request.families],
                mounted: surface !== null,
                opening: surface !== null && progressiveOpenPending(surface),
              };
              asked.push(entry);
              await hold(entry);
              return undefined;
            },
          }
        : {}),
    });
    editors.push(editor);
    return editor;
  };
  const bob = open(peers.bob, false);
  await until(() => opened(bob));
  const alice = open(peers.alice, true);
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
  return { peers, alice, bob, asked, containers, sync, converged };
}

/** Open the saved bytes in a fresh editor, with no collaboration, and compare. */
async function expectReopened(editor: Editor, expected: readonly string[]): Promise<void> {
  const bytes = new Uint8Array(await editor.save());
  const container = viewportHost();
  const reopened = createDocxEditor({ container, document: bytes });
  editors.push(reopened);
  await until(() => opened(reopened));
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(editor.surface!.session.currentPackage())
  );
  const texts = bodyTexts(reopened);
  for (const text of expected) expect(texts).toContain(text);
}

test('cover edits during an opening converge with table row edits through history, reconnect, and reopen', async () => {
  const scan = holdAfterMount();
  const { peers, alice, bob, asked, containers, sync, converged } = await openPair(scan.hold);
  try {
    await scan.started;
    // Alice's surface is mounted and still lays out its opening.
    expect(progressiveOpenPending(alice.surface!)).toBe(true);
    // The first request asks for the cover face before the mount.
    const first = asked[0]!;
    expect(first.mounted).toBe(false);
    expect(first.families).toContain(COVER_FACE);
    // The cover is on Alice's first page on every opening path.
    const coverId = paragraphStarting(alice, 'Cover title');
    expect(laidOut(alice, coverId)).toBe(true);
    const firstRow = paragraphStarting(alice, 'Row 0 left');
    expect(first.families).not.toContain(TABLE_FACE);
    expect(asked.some((request) => request.mounted && request.families.includes(TABLE_FACE))).toBe(
      true
    );
    expect(laidOut(alice, firstRow)).toBe(false);

    // Alice types on the cover. Bob types in a cell and deletes another row.
    place(alice, coverId, 0);
    expect(alice.exec({ type: 'insertText', text: 'Alice ' }).ok).toBe(true);
    place(bob, paragraphStarting(bob, 'Row 50 left'), 0);
    expect(bob.exec({ type: 'insertText', text: 'Bob ' }).ok).toBe(true);
    place(bob, paragraphStarting(bob, 'Row 80 left'), 2);
    expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
    converged();
    // The remote table edits do not finish Alice's opening: the collaboration host leaves it
    // to its background slices.
    expect(progressiveOpenPending(alice.surface!)).toBe(true);
    expect(bodyTexts(alice)).toContain('Alice Cover title');
    expect(bodyTexts(alice)).toContain('Bob Row 50 left');
    expect(bodyTexts(alice)).not.toContain('Row 80 left');

    // Bob's caret in a cell reaches Alice. It has a place on her pages once the table is laid
    // out there.
    const remoteRow = paragraphStarting(bob, 'Row 10 right');
    place(bob, remoteRow, 3);
    shareAwareness(peers.bob, peers.alice);
    const remote = peers.alice.room.session.remoteSelections();
    expect(remote.map((selection) => selection.head.nodeId)).toContain(remoteRow);
    expect(laidOut(alice, remoteRow)).toBe(false);
    // Alice's caret on the cover reaches Bob, and has a place on his first page.
    shareAwareness(peers.alice, peers.bob);
    const back = peers.bob.room.session.remoteSelections();
    expect(back.map((selection) => selection.head.nodeId)).toContain(coverId);
    expect(caretAt(bob.surface!.layout(), { paragraphId: coverId, offset: 6 })?.pageIndex).toBe(0);

    // Offline: Alice types on the cover, and Bob inserts a row and deletes a cell's text.
    peers.pause();
    place(alice, coverId, 'Alice Cover title'.length);
    alice.surface!.type(' offline');
    place(bob, paragraphStarting(bob, 'Row 30 left'), 0);
    expect(bob.exec({ type: 'insertRow', where: 'below' }).ok).toBe(true);
    const cleared = paragraphStarting(bob, 'Row 60 right');
    place(bob, cleared, 0, 'Row 60 right'.length);
    expect(bob.surface!.deleteSelection()).toBe(true);
    sync();
    expect(bodyTexts(alice)).toContain('Row 60 right');
    peers.resume();
    converged();
    expect(progressiveOpenPending(alice.surface!)).toBe(true);
    expect(bodyTexts(alice)).toContain('Alice Cover title offline');
    expect(bodyTexts(alice)).not.toContain('Row 60 right');
  } finally {
    scan.release();
  }

  // The opening ends on both sides with the same pages.
  await until(() => opened(alice) && opened(bob));
  for (const container of containers) expectWindowedPaint(container);
  converged();
  expect(alice.surface!.layout().pages.length).toBe(bob.surface!.layout().pages.length);
  expect(asked.some((entry) => entry.families.includes(TABLE_FACE))).toBe(true);
  // Bob's remote caret now has the place on Alice's pages that it has on his own.
  const row = paragraphStarting(alice, 'Row 10 right');
  const there = caretAt(alice.surface!.layout(), { paragraphId: row, offset: 3 });
  const here = caretAt(bob.surface!.layout(), { paragraphId: row, offset: 3 });
  expect(there).not.toBeNull();
  expect(there!.pageIndex).toBe(here!.pageIndex);
  expect(there!.y).toBe(here!.y);

  // Bob undoes his row edits: the deleted row and the cleared text come back.
  const rows = () => bodyTexts(alice).filter((text) => /^(Bob )?Row \d+ left$/.test(text)).length;
  // Row 80 is gone, and the inserted row has empty cells.
  expect(rows()).toBe(ROWS - 1);
  expect(bodyTexts(alice).filter((text) => text === '').length).toBeGreaterThanOrEqual(2);
  while (!bodyTexts(alice).includes('Row 80 left')) {
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
  }
  expect(bodyTexts(alice)).toContain('Row 60 right');
  expect(rows()).toBe(ROWS);
  // Alice undoes and redoes her cover edit.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converged();
  expect(bodyTexts(bob)).not.toContain('Alice Cover title offline');
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  expect(bodyTexts(bob)).toContain('Alice Cover title offline');
  // Bob redoes the row deletion.
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  expect(bodyTexts(alice)).not.toContain('Row 80 left');

  // Save and reopen keeps the converged document, and a late peer joins it.
  await expectReopened(alice, ['Alice Cover title offline', 'Bob Row 50 left']);
  const late = await harness.join(peers.alice, 'late-peer');
  expect(saveReopenDigest(late.store.currentPackage())).toEqual(
    saveReopenDigest(alice.surface!.session.currentPackage())
  );
}, 120_000);

test('deleting the cover while it is edited during an opening converges and restores', async () => {
  const scan = holdAfterMount();
  const { peers, alice, bob, containers, sync, converged } = await openPair(scan.hold);
  try {
    await scan.started;
    expect(progressiveOpenPending(alice.surface!)).toBe(true);

    // Offline: Alice types on the cover's second paragraph, before its page break. Bob deletes
    // the cover text from its start to the end of that paragraph's text, and a table row.
    const titleId = paragraphStarting(bob, 'Cover title');
    const preparedId = paragraphStarting(bob, 'Prepared for review');
    peers.pause();
    place(alice, preparedId, 'Prepared'.length);
    alice.surface!.type(' and edited');
    place(bob, titleId, 0);
    bob.surface!.setSelection({
      anchor: { paragraphId: titleId, offset: 0 },
      head: { paragraphId: preparedId, offset: 'Prepared for review'.length },
    });
    expect(bob.surface!.deleteSelection()).toBe(true);
    place(bob, paragraphStarting(bob, 'Row 5 left'), 0);
    expect(bob.exec({ type: 'deleteRow' }).ok).toBe(true);
    sync();
    peers.resume();
    converged();
    // Alice's opening goes on over the changed cover.
    expect(progressiveOpenPending(alice.surface!)).toBe(true);
    expect(bodyTexts(alice).some((text) => text.includes('Cover title'))).toBe(false);
    expect(bodyTexts(alice)).not.toContain('Row 5 left');

    // Bob undoes both deletions while Alice is still opening.
    while (!bodyTexts(alice).includes('Row 5 left')) {
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      converged();
    }
    expect(bob.exec({ type: 'undo' }).ok).toBe(true);
    converged();
    expect(bodyTexts(alice).some((text) => text.startsWith('Cover title'))).toBe(true);
  } finally {
    scan.release();
  }

  await until(() => opened(alice) && opened(bob));
  for (const container of containers) expectWindowedPaint(container);
  converged();
  expect(alice.surface!.layout().pages.length).toBe(bob.surface!.layout().pages.length);
  // Alice's offline text survives the restore of the cover around it.
  expect(bodyTexts(alice).some((text) => text.includes(' and edited'))).toBe(true);
  // The page break survives too: the table starts on a later page than the cover.
  const titleId = paragraphStarting(alice, 'Cover title');
  const rowId = paragraphStarting(alice, 'Row 0 left');
  for (const editor of [alice, bob]) {
    const layout = editor.surface!.layout();
    expect(caretAt(layout, { paragraphId: titleId, offset: 0 })!.pageIndex).toBe(0);
    expect(caretAt(layout, { paragraphId: rowId, offset: 0 })!.pageIndex).toBeGreaterThan(0);
  }
  expect(bob.exec({ type: 'redo' }).ok).toBe(true);
  converged();
  await expectReopened(bob, ['Row 6 left']);
}, 120_000);
