/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A cut of whole table rows (`w:tr`, CT_Row, ECMA-376 Part 1 §17.4.78) and the paste of that
// cut move the rows, while a peer types into a cell (`w:tc`, CT_Tc, §17.4.65) of a cut row.
// The paste lands above the row at a cell caret, or above rows selected as rows. Both peers
// show the typing in the pasted row: in both delivery orders and both client orders, through
// undo and redo, a second paste, and save and reopen. A copy, and a paste of a fragment that
// no cut of this session wrote, take no typing.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { selectCellRectangle } from '../../../../core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { paragraphTextFromLayout } from '../../../../core/src/layout/semantic-interaction.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
let harness: ReturnType<typeof createPeerHarness>;
const editors: Editor[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
  harness.cleanup();
});

function mount(options: Parameters<typeof createDocxEditor>[0]) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  return editor;
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (name: string) =>
  `<w:tr><w:tc>${p(`${name}1`)}</w:tc><w:tc>${p(`${name}2`)}</w:tc></w:tr>`;
const BODY =
  p('Before') +
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `${row('A')}${row('B')}${row('C')}</w:tbl>` +
  p('After');

const text = (editor: Editor) => editor.surface!.session.bodyText();
const START = 'Before\nA1\nA2\nB1\nB2\nC1\nC2\nAfter';
const CUT = 'Before\nA1\nA2\nB1\nB2\nAfter';
/** Row C moved above row A, with the peer's typing after "C1". */
const MOVED = 'Before\nC1!\nC2\nA1\nA2\nB1\nB2\nAfter';

async function peers() {
  const pair = await harness.pair(zipDocument(BODY));
  const [alice, bob] = [pair.alice, pair.bob].map((peer) => {
    peer.detach();
    return mount({
      document: peer.room.document,
      modules: [collaborationModule({ session: peer.room.session })],
    });
  }) as [Editor, Editor];
  const flush = () => {
    pair.alice.room.session.flushPendingJournals();
    pair.bob.room.session.flushPendingJournals();
  };
  const converge = () => {
    flush();
    expect(packageFingerprint(alice.surface!.session.currentPackage())).toBe(
      packageFingerprint(bob.surface!.session.currentPackage())
    );
  };
  return { pair, alice, bob, flush, converge };
}

async function reopenMatches(editor: Editor) {
  const reopened = mount({ document: new Uint8Array(await editor.save()) });
  expect(text(reopened)).toBe(text(editor));
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(editor.surface!.session.currentPackage())
  );
}

function caretIn(editor: Editor, text: string, offset = 0) {
  const surface = editor.surface!;
  const id = surface.session
    .paragraphIds()
    .find((paragraphId) => paragraphTextFromLayout(surface.layout(), paragraphId) === text);
  if (!id) throw new Error(`no paragraph ${text}`);
  surface.setSelection({ anchor: { paragraphId: id, offset }, head: { paragraphId: id, offset } });
}

/** The flavours the next clipboard write puts on a stub clipboard, as a browser keeps them. */
async function clipboardWriteOf(write: () => void): Promise<{ text: string; html: string }> {
  let written: Promise<Record<string, string>> | null = null;
  class StubItem {
    constructor(readonly items: Record<string, Blob>) {}
  }
  const clipboard = {
    write: (items: StubItem[]) => {
      written = Promise.all(
        Object.entries(items[0]!.items).map(async ([type, blob]) => [type, await blob.text()])
      ).then((pairs) => Object.fromEntries(pairs) as Record<string, string>);
      return written.then(() => undefined);
    },
    writeText: async () => undefined,
  };
  const realm = window as unknown as Record<string, unknown>;
  const saved = {
    item: realm.ClipboardItem,
    clipboard: Object.getOwnPropertyDescriptor(navigator, 'clipboard'),
  };
  realm.ClipboardItem = StubItem;
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: clipboard });
  try {
    write();
  } finally {
    realm.ClipboardItem = saved.item;
    if (saved.clipboard) Object.defineProperty(navigator, 'clipboard', saved.clipboard);
    else delete (navigator as { clipboard?: unknown }).clipboard;
  }
  expect(written).not.toBeNull();
  const flavours = await written!;
  return { text: flavours['text/plain']!, html: flavours['text/html']! };
}

/** Select row `index` whole, as a drag over its cells does, or as the row grip does. */
function selectRow(editor: Editor, index: number, asRows = false) {
  selectCellRectangle(
    editor.surface!,
    { row: index, column: 0 },
    { row: index, column: 1 },
    {
      asRows,
    }
  );
}

/** Cut row C with the editor command; returns what the cut put on the clipboard. */
function cutRowC(editor: Editor, asRows = false) {
  selectRow(editor, 2, asRows);
  return clipboardWriteOf(() => expect(editor.exec({ type: 'cut' }).ok).toBe(true));
}

type Copied = { text: string; html: string };
type Paste = (editor: Editor, copied: Copied) => void;

/** At a caret in the first cell of row A: the rows go above row A. */
const pasteAtCaret: Paste = (editor, copied) => {
  caretIn(editor, 'A1');
  expect(editor.surface!.pasteRich(copied.text, copied.html)).toBe(true);
};

/** Over row A selected as a row: the rows go above it. */
const pasteOverRow: Paste = (editor, copied) => {
  selectRow(editor, 0, true);
  expect(editor.exec({ type: 'paste', text: copied.text, html: copied.html }).ok).toBe(true);
};

/**
 * Alice cuts row C while Bob types `typed` at `offset` in "C1". She pastes the cut with
 * `paste`, after Bob's typing reached her (`late` false) or before it did.
 */
async function racedRowMove(
  late: boolean,
  paste: Paste = pasteAtCaret,
  options: { offset?: number; typed?: string; asRows?: boolean } = {}
) {
  const room = await peers();
  room.pair.pause();
  const copied = await cutRowC(room.alice, options.asRows);
  caretIn(room.bob, 'C1', options.offset ?? 2);
  room.bob.surface!.type(options.typed ?? '!');
  room.flush();
  if (!late) {
    room.pair.resume();
    room.flush();
  }
  paste(room.alice, copied);
  if (late) {
    room.flush();
    room.pair.resume();
  }
  room.converge();
  return { ...room, copied };
}

// Both client orders: the order decides which of two concurrent writes Yjs keeps.
for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    beforeEach(() => {
      harness = createPeerHarness(
        `table-row-cut-move-${order.alice}`,
        { offlineEditing: true },
        order
      );
    });

    for (const late of [false, true]) {
      const when = late ? 'after the paste' : 'before the paste';

      test(`typing that reaches the cutter ${when} shows in the row pasted at a caret`, async () => {
        const { alice, bob } = await racedRowMove(late);
        expect(text(alice)).toBe(MOVED);
        expect(text(bob)).toBe(MOVED);
        await reopenMatches(alice);
        await reopenMatches(bob);
      });

      test(`typing delivered ${when} shows in a row pasted over a selected row`, async () => {
        const { alice, bob } = await racedRowMove(late, pasteOverRow, { asRows: true });
        expect(text(alice)).toBe(MOVED);
        expect(text(bob)).toBe(MOVED);
        await reopenMatches(bob);
      });

      test(`typing at the start of a cut cell delivered ${when} keeps its place`, async () => {
        const { alice, bob } = await racedRowMove(late, pasteAtCaret, { offset: 0, typed: '>' });
        expect(text(alice)).toBe(MOVED.replace('C1!', '>C1'));
        expect(text(bob)).toBe(text(alice));
        await reopenMatches(alice);
      });

      test(`undo and redo of the paste and the cut keep typing delivered ${when}`, async () => {
        const { alice, bob, converge } = await racedRowMove(late);
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        converge();
        expect(text(bob)).toBe(CUT);
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        converge();
        expect(text(bob)).toBe(START.replace('C1', 'C1!'));
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        converge();
        expect(text(alice)).toBe(MOVED);
        expect(text(bob)).toBe(MOVED);
        await reopenMatches(alice);
      });

      test(`the peer undoes and redoes typing delivered ${when}`, async () => {
        const { alice, bob, converge } = await racedRowMove(late);
        expect(bob.exec({ type: 'undo' }).ok).toBe(true);
        converge();
        expect(text(alice)).toBe(MOVED.replace('C1!', 'C1'));
        expect(bob.exec({ type: 'redo' }).ok).toBe(true);
        converge();
        expect(text(alice)).toBe(MOVED);
        expect(text(bob)).toBe(MOVED);
      });
    }

    test('a second paste of the cut row shows the typing once', async () => {
      const { alice, bob, converge, copied } = await racedRowMove(false);
      caretIn(alice, 'B1');
      expect(alice.surface!.pasteRich(copied.text, copied.html)).toBe(true);
      converge();
      expect(text(alice)).toBe('Before\nC1!\nC2\nA1\nA2\nC1\nC2\nB1\nB2\nAfter');
      expect(text(bob)).toBe(text(alice));
      await reopenMatches(bob);
    });

    test('a paste after an undo of the first paste still moves the typing', async () => {
      const { alice, bob, converge, copied } = await racedRowMove(true);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge();
      expect(text(bob)).toBe(CUT);
      caretIn(alice, 'B1');
      expect(alice.surface!.pasteRich(copied.text, copied.html)).toBe(true);
      converge();
      expect(text(alice)).toBe('Before\nA1\nA2\nC1!\nC2\nB1\nB2\nAfter');
      expect(text(bob)).toBe(text(alice));
    });

    test('typing after the paste goes into the pasted row', async () => {
      const { alice, bob, converge } = await racedRowMove(false);
      caretIn(bob, 'C1!', 3);
      bob.surface!.type('x');
      converge();
      expect(text(alice)).toBe(MOVED.replace('C1!', 'C1!x'));
      expect(text(bob)).toBe(text(alice));
    });

    test('a copied row takes no typing, and the typing stays in its row', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      selectRow(alice, 2);
      const copied = await clipboardWriteOf(() =>
        expect(alice.exec({ type: 'copy' }).ok).toBe(true)
      );
      caretIn(bob, 'C1', 2);
      bob.surface!.type('!');
      flush();
      pasteAtCaret(alice, copied);
      flush();
      pair.resume();
      converge();
      expect(text(alice)).toBe('Before\nC1\nC2\nA1\nA2\nB1\nB2\nC1!\nC2\nAfter');
      expect(text(bob)).toBe(text(alice));
    });

    test('a pasted row that no cut of this session wrote takes no typing', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      const copied = await cutRowC(alice);
      // The same fragment without the cut's local id, as another application gives it.
      const foreign = {
        ...copied,
        html: copied.html.replace(/ data-docx-cut="[^"]*"/, ''),
      };
      expect(foreign.html).not.toBe(copied.html);
      caretIn(bob, 'C1', 2);
      bob.surface!.type('!');
      flush();
      pasteAtCaret(alice, foreign);
      flush();
      pair.resume();
      converge();
      expect(text(alice)).toBe('Before\nC1\nC2\nA1\nA2\nB1\nB2\nAfter');
      expect(text(bob)).toBe(text(alice));
    });

    test('a cut row that is never pasted keeps the typing out of view', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      await cutRowC(alice);
      caretIn(bob, 'C1', 2);
      bob.surface!.type('!');
      flush();
      pair.resume();
      converge();
      expect(text(alice)).toBe(CUT);
      expect(text(bob)).toBe(CUT);
      await reopenMatches(alice);
    });
  });
}
