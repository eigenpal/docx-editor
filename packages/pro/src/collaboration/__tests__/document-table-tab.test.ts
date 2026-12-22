/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Tab in a table cell, between two collaborating editors: moving between cells changes only the
// selection; Tab in the last cell adds a row, which converges with concurrent typing, concurrent
// Tabs, and a concurrent row deletion, through undo and redo, and after save and reopen. A cell
// selected with Tab stays selected, with no caret of either kind, through a collaborator's edit.
import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { createKeyDownHandler } from '../../../../core/src/editor/surface-input.ts';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';

const harness = createPeerHarness('table-tab-room', { offlineEditing: true });
type Editor = ReturnType<typeof createDocxEditor>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>${paragraph(text)}</w:tc>`;
/** A 2x2 table A1 B1 / A2 B2, then `End`. Paragraph indexes: A1 0, B1 1, A2 2, B2 3. */
const body =
  '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${cell('A1')}${cell('B1')}</w:tr><w:tr>${cell('A2')}${cell('B2')}</w:tr></w:tbl>` +
  paragraph('End');

async function pair(source = body) {
  const peers = await harness.pair(zipDocument(source));
  const [alice, bob] = [peers.alice, peers.bob].map((peer) => {
    peer.detach();
    const container = document.createElement('div');
    containers.push(container);
    const editor = createDocxEditor({
      container,
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
    editors.push(editor);
    return editor;
  }) as [Editor, Editor];
  const surface = (editor: Editor) => editor.surface!;
  const flush = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
  };
  const rows = (editor: Editor) =>
    surface(editor)
      .layout()
      .pages[0]!.fragments.find((fragment) => fragment.kind === 'table')!.rows.length;
  /** Both sides hold the same package and layout, and it reopens with the same rows. */
  const converge = () => {
    flush();
    const left = surface(alice).session.currentPackage();
    const right = surface(bob).session.currentPackage();
    expect(packageFingerprint(left)).toBe(packageFingerprint(right));
    expect(saveReopenDigest(left)).toEqual(saveReopenDigest(right));
    const reopened = createDocxEditor({
      container: document.createElement('div'),
      document: writeOoxmlPackage(left),
    });
    try {
      expect(rows(reopened)).toBe(rows(alice));
    } finally {
      reopened.destroy();
    }
  };
  const caret = (editor: Editor, index: number, offset: number) => {
    const paragraphId = [...surface(editor).session.paragraphIds()][index]!;
    surface(editor).setSelection({
      anchor: { paragraphId, offset },
      head: { paragraphId, offset },
    });
  };
  const tab = (editor: Editor) =>
    createKeyDownHandler(surface(editor))({
      key: 'Tab',
      preventDefault: () => {},
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
    } as KeyboardEvent);
  return { peers, alice, bob, surface, flush, rows, converge, caret, tab };
}

test('Tab in the last cell adds a row that converges through typing, history, and reopen', async () => {
  const { peers, alice, bob, surface, flush, rows, converge, caret, tab } = await pair();

  // Moving between cells changes nothing the other side sees.
  const before = packageFingerprint(surface(alice).session.currentPackage());
  caret(alice, 0, 2);
  tab(alice);
  flush();
  expect(packageFingerprint(surface(bob).session.currentPackage())).toBe(before);

  // Offline, one side adds a row with Tab while the other types in the last cell.
  peers.pause();
  caret(alice, 3, 2);
  tab(alice);
  surface(alice).type('New');
  caret(bob, 3, 2);
  surface(bob).type(' edited');
  flush();
  peers.resume();
  converge();
  expect(rows(bob)).toBe(3);
  expect(bob.findMatches('B2 edited')).toHaveLength(1);
  expect(bob.findMatches('New')).toHaveLength(1);

  // Two undo steps: the typed text, then the added row. The other side follows each.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.findMatches('New')).toHaveLength(0);
  expect(rows(bob)).toBe(3);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(rows(bob)).toBe(2);
  expect(bob.findMatches('B2 edited')).toHaveLength(1);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
  expect(rows(bob)).toBe(3);
  expect(bob.findMatches('New')).toHaveLength(1);
});

test('Tab reaches a paragraph and a row that a collaborator adds, with other tables around', async () => {
  // Three equal tables. The caret is in the second one: A1 5, B1 6, A2 7, B2 8.
  const { alice, bob, surface, flush, converge, caret, tab } = await pair(body.repeat(3));
  const ids = () => [...surface(alice).session.paragraphIds()];
  const selected = () => surface(alice).state().selection;
  caret(alice, 5, 2);
  tab(alice);
  expect(selected().head).toEqual({ paragraphId: ids()[6]!, offset: 2 });

  // Bob splits the paragraph of B1. The new paragraph gets its id in the session.
  caret(bob, 6, 1);
  surface(bob).splitParagraph();
  flush();
  caret(alice, 5, 2);
  tab(alice);
  expect(selected()).toEqual({
    anchor: { paragraphId: ids()[6]!, offset: 0 },
    head: { paragraphId: ids()[7]!, offset: 1 },
  });

  // Bob adds a row with Tab in the last cell, and types in both of its cells.
  caret(bob, 9, 2);
  tab(bob);
  surface(bob).type('A3');
  tab(bob);
  surface(bob).type('B3');
  flush();
  caret(alice, 9, 2);
  tab(alice);
  expect(selected()).toEqual({
    anchor: { paragraphId: ids()[10]!, offset: 0 },
    head: { paragraphId: ids()[10]!, offset: 2 },
  });
  surface(alice).type('Mine');
  converge();
  expect(bob.findMatches('Mine')).toHaveLength(1);
  expect(bob.findMatches('A3')).toHaveLength(0);
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.findMatches('A3')).toHaveLength(1);
});

test('concurrent Tabs in the last cell, and a Tab against a deleted last row, converge', async () => {
  const { peers, alice, bob, surface, flush, rows, converge, caret, tab } = await pair();

  // Both sides press Tab in the last cell offline: each adds its own row.
  peers.pause();
  caret(alice, 3, 2);
  tab(alice);
  surface(alice).type('Alice');
  caret(bob, 3, 2);
  tab(bob);
  surface(bob).type('Bob');
  flush();
  peers.resume();
  converge();
  expect(rows(alice)).toBe(4);
  expect(alice.findMatches('Alice')).toHaveLength(1);
  expect(alice.findMatches('Bob')).toHaveLength(1);

  // One side deletes the last row while the other presses Tab in it and types.
  const last = rows(alice) - 1;
  const lastCell = 2 * last + 1;
  peers.pause();
  caret(alice, lastCell, 0);
  expect(alice.exec({ type: 'deleteRow' }).ok).toBe(true);
  caret(bob, lastCell, 0);
  tab(bob);
  surface(bob).type('After delete');
  flush();
  peers.resume();
  converge();
});

test('a cell selected with Tab keeps its selection and its caret state through a remote edit', async () => {
  const { alice, bob, surface, flush, converge, caret, tab } = await pair();
  // The painted caret needs a focused surface in the document.
  const container = containers[0]!;
  document.body.append(container);
  surface(alice).focus();
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  const painted = () => container.querySelector('.docx-editor-one-surface__caret');
  const ids = () => [...surface(alice).session.paragraphIds()];

  caret(alice, 0, 2);
  expect(painted()).not.toBeNull();
  expect(pages.style.caretColor).toBe('transparent');

  // Tab selects the next cell: a range draws no caret, so the suppression has nothing to
  // hand back and the pages keep their style.
  tab(alice);
  const selected = () => surface(alice).state().selection;
  expect(selected()).toEqual({
    anchor: { paragraphId: ids()[1]!, offset: 0 },
    head: { paragraphId: ids()[1]!, offset: 2 },
  });
  expect(painted()).toBeNull();
  expect(pages.style.caretColor).toBe('transparent');

  // A collaborator types in another cell. The repaint keeps the selection and its caret state.
  caret(bob, 2, 2);
  surface(bob).type(' remote');
  flush();
  expect(alice.findMatches('A2 remote')).toHaveLength(1);
  expect(selected().anchor).toEqual({ paragraphId: ids()[1]!, offset: 0 });
  expect(selected().head).toEqual({ paragraphId: ids()[1]!, offset: 2 });
  expect(painted()).toBeNull();
  expect(pages.style.caretColor).toBe('transparent');

  // The next Tab selects the cell the collaborator typed in, with the remote text.
  tab(alice);
  expect(selected().head).toEqual({ paragraphId: ids()[2]!, offset: 'A2 remote'.length });

  // Typing replaces it, the caret returns, and both sides converge.
  surface(alice).type('Mine');
  expect(painted()).not.toBeNull();
  expect(pages.style.caretColor).toBe('transparent');
  converge();
  expect(bob.findMatches('Mine')).toHaveLength(1);
  expect(bob.findMatches('A2 remote')).toHaveLength(0);

  // Undo restores the collaborator's text on both sides.
  expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(bob.findMatches('A2 remote')).toHaveLength(1);
});

/** Count reads of the layout's pages by the table cell lookups while `run` runs. */
function cellLookupPageReads(pages: readonly unknown[], run: () => void): number {
  let reads = 0;
  const slots = pages.map((_, i) => Object.getOwnPropertyDescriptor(pages, i)!);
  slots.forEach((slot, i) =>
    Object.defineProperty(pages, i, {
      configurable: true,
      enumerable: slot.enumerable,
      get() {
        if (/semantic-cell-selection|table-caret-context/.test(new Error().stack ?? '')) reads += 1;
        return slot.value;
      },
    })
  );
  try {
    run();
  } finally {
    slots.forEach((slot, i) => Object.defineProperty(pages, i, slot));
  }
  return reads;
}

// A paragraph (`p`, CT_P, ECMA-376 Part 1 §17.3.1.22) made in the session has an id that names no
// part. Its ancestors still show that no cell (`tc`, CT_Tc, §17.4.65) holds it.
test('Tab in a paragraph made in the session reads no page for a cell, and follows it into one', async () => {
  const { peers, alice, bob, surface, flush, converge, caret, tab } = await pair();
  const texts = (editor: Editor) => surface(editor).session.bodyText().split('\n');
  const lookups = (editor: Editor) =>
    cellLookupPageReads(surface(editor).layout().pages, () => tab(editor));

  // One side adds a paragraph below the table and presses Tab in it. The other side does too.
  caret(alice, 4, 3);
  expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
  surface(alice).type('Made');
  expect(surface(alice).state().selection.head.paragraphId).not.toContain('#');
  expect(lookups(alice)).toBe(0);
  converge();
  expect(texts(bob)).toEqual(['A1', 'B1', 'A2', 'B2', 'End', 'Made\t']);
  caret(bob, 5, 0);
  expect(lookups(bob)).toBe(0);
  converge();
  expect(texts(alice).at(-1)).toBe('\tMade\t');

  // Offline, one side presses Tab in the paragraph while the other deletes it.
  peers.pause();
  caret(alice, 5, 0);
  expect(lookups(alice)).toBe(0);
  const [end, made] = [...surface(bob).session.paragraphIds()].slice(-2);
  surface(bob).setSelection({
    anchor: { paragraphId: end!, offset: 3 },
    head: { paragraphId: made!, offset: '\tMade\t'.length },
  });
  surface(bob).deleteBackward();
  flush();
  peers.resume();
  converge();
  expect(texts(alice).slice(0, 4)).toEqual(['A1', 'B1', 'A2', 'B2']);
  expect(texts(alice)).not.toContain('\tMade\t');

  // A paragraph made in a cell is in the cell on both sides: Tab goes to the next cell.
  caret(alice, 0, 2);
  expect(alice.exec({ type: 'splitParagraph' }).ok).toBe(true);
  surface(alice).type('More');
  converge();
  for (const editor of [alice, bob]) {
    caret(editor, 1, 0);
    expect(surface(editor).state().selection.head.paragraphId).not.toContain('#');
    expect(lookups(editor)).toBeGreaterThan(0);
    const b1 = [...surface(editor).session.paragraphIds()][2]!;
    expect(surface(editor).state().selection).toEqual({
      anchor: { paragraphId: b1, offset: 0 },
      head: { paragraphId: b1, offset: 2 },
    });
  }

  // Undo and redo of the paragraph in the cell reach the other side.
  while (texts(alice).includes('More')) expect(alice.exec({ type: 'undo' }).ok).toBe(true);
  converge();
  expect(alice.exec({ type: 'redo' }).ok).toBe(true);
  converge();
});
