/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A cut and a paste of its copy move content, while a peer types into that content. Alice cuts
// a heading paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22) and the table under it
// (`w:tbl`, CT_Tbl, §17.4.37), and Bob types into a paragraph in one of its cells (`w:tc`,
// CT_Tc, §17.4.65). The cut and the paste go through the clipboard events, as a user's do. The
// paste shows Bob's typing in the pasted table on both participants, whether it arrives before
// or after the paste, through undo, redo, and save and reopen. Nothing else moves peer text:
// a delete, typing or pasting the same text, or a paste of another copy.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { createDocxEditor } from '@docx-editor.dev/core/editor';
import { collaborationModule } from '../collaboration-module.ts';
import { createPeerHarness, zipDocument } from './document-peer-support.ts';
import { packageFingerprint, saveReopenDigest } from './document-support.ts';
import { paragraphTextFromLayout } from '../../../../core/src/layout/semantic-interaction.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
type Editor = ReturnType<typeof createDocxEditor>;
let harness: ReturnType<typeof createPeerHarness>;
const editors: Editor[] = [];
const containers = new Map<Editor, HTMLElement>();
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.values()) container.remove();
  containers.clear();
  harness.cleanup();
});

function mount(options: Parameters<typeof createDocxEditor>[0]) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ ...options, container });
  editors.push(editor);
  containers.set(editor, container);
  return editor;
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;
const table = (rows: readonly (readonly [string, string])[]) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  rows.map(([left, right]) => `<w:tr>${cell(left)}${cell(right)}</w:tr>`).join('') +
  '</w:tbl>';
const BODY =
  p('Schedule A') +
  p('Text under A.') +
  p('Schedule B') +
  table([
    ['Item', 'Limit'],
    ['Building', '1,000'],
  ]) +
  p('Text after B.');
/** Two cells hold the same label, so text alone cannot tell them apart. */
const LABELS =
  p('Schedule A') +
  p('Schedule B') +
  table([
    ['Limit', 'Limit'],
    ['Limit', 'Limit'],
  ]) +
  p('Text after B.');

const text = (editor: Editor) => editor.surface!.session.bodyText();

async function peers(body = BODY) {
  const pair = await harness.pair(zipDocument(body));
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

/** The paragraphs that show `text`, in document order. */
function paragraphsIn(editor: Editor, text: string): string[] {
  const surface = editor.surface!;
  return surface.session
    .paragraphIds()
    .filter((paragraphId) => paragraphTextFromLayout(surface.layout(), paragraphId) === text);
}

function paragraphIn(editor: Editor, text: string, nth = 0): string {
  const id = paragraphsIn(editor, text)[nth];
  if (!id) throw new Error(`no paragraph ${text}`);
  return id;
}

function caretIn(editor: Editor, text: string, offset = 0, nth = 0) {
  const id = paragraphIn(editor, text, nth);
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset },
    head: { paragraphId: id, offset },
  });
}

/** Dispatch one clipboard event on the editor's pages, as the browser does. */
function clipboardEvent(editor: Editor, type: 'copy' | 'cut' | 'paste', data = new DataTransfer()) {
  const pages = containers.get(editor)!.querySelector<HTMLElement>('.docx-pages')!;
  const event = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData: data });
  pages.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  return data;
}

function selectScheduleB(editor: Editor) {
  editor.surface!.setSelection({
    anchor: { paragraphId: paragraphIn(editor, 'Schedule B'), offset: 0 },
    head: { paragraphId: paragraphIn(editor, 'Text after B.'), offset: 0 },
  });
}

/** Cut Schedule B and its table through the `cut` event; returns the clipboard. */
function cutScheduleB(editor: Editor): DataTransfer {
  selectScheduleB(editor);
  const data = clipboardEvent(editor, 'cut');
  expect(data.getData('text/html')).toContain('data-docx-cut="');
  return data;
}

function pasteAt(editor: Editor, data: DataTransfer, paragraph: string, offset = 0) {
  caretIn(editor, paragraph, offset);
  clipboardEvent(editor, 'paste', data);
}

const MOVED = 'Schedule B\nItem\nLimit\nBuildingw\n1,000\nSchedule A\nText under A.\nText after B.';
const START = 'Schedule A\nText under A.\nSchedule B\nItem\nLimit\nBuilding\n1,000\nText after B.';
const DELETED = 'Schedule A\nText under A.\nText after B.';

async function reopenMatches(editor: Editor) {
  const reopened = mount({ document: new Uint8Array(await editor.save()) });
  expect(text(reopened)).toBe(text(editor));
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(editor.surface!.session.currentPackage())
  );
}

/** Bob types after "Building" while Alice's cut has not reached him. */
function bobTypesIntoCutCell(room: Awaited<ReturnType<typeof peers>>) {
  caretIn(room.bob, 'Building', 8);
  room.bob.surface!.type('w');
  room.flush();
}

/** Alice cuts Schedule B and its table while Bob types after "Building"; then she pastes. */
async function racedMove() {
  const room = await peers();
  room.pair.pause();
  const clipboard = cutScheduleB(room.alice);
  bobTypesIntoCutCell(room);
  room.pair.resume();
  room.flush();
  pasteAt(room.alice, clipboard, 'Schedule A');
  room.converge();
  return room;
}

// Both client orders: the order decides which of two concurrent writes Yjs keeps.
for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    beforeEach(() => {
      harness = createPeerHarness(
        `cut-paste-typing-${order.alice}`,
        { offlineEditing: true },
        order
      );
    });

    for (const [first, last, start, end, expected] of [
      ['Hello foo world', 'Hello foo world', 6, 9, 'Hello world\nfoo End.'],
      ['Hello foo world', 'Hello foo world', 6, 8, 'Hello o world\nfoEnd.'],
      ['Alpha one', 'Beta two', 6, 4, 'Alpha \n two\none\nBetaEnd.'],
    ] as const) {
      test(`a partial cut from ${first} leaves the unselected text in place`, async () => {
        const { alice, bob, converge } = await peers(
          p(first) + (first === last ? '' : p(last)) + p('End.')
        );
        alice.surface!.setSelection({
          anchor: { paragraphId: paragraphIn(alice, first), offset: start },
          head: { paragraphId: paragraphIn(alice, last), offset: end },
        });
        const clipboard = clipboardEvent(alice, 'cut');
        pasteAt(alice, clipboard, 'End.');
        converge();
        expect(text(alice)).toBe(expected);
        expect(text(bob)).toBe(expected);
        await reopenMatches(bob);
      });
    }

    test('a word cut and paste keep spacing after a concurrent edit and undo', async () => {
      const room = await peers(p('red green blue.'));
      const { alice, bob, pair, converge, flush } = room;
      const body = 'red green blue.';
      caretIn(alice, body, 4);
      alice.surface!.navigate('wordRight', true);
      pair.pause();
      const cut = clipboardEvent(alice, 'cut');
      expect(cut.getData('text/plain')).toBe('green');
      caretIn(bob, body, body.length);
      bob.surface!.type('!');
      flush();
      pair.resume();
      converge();
      expect(text(alice)).toBe('red blue.!');
      caretIn(alice, text(alice), text(alice).length);
      clipboardEvent(alice, 'paste', cut);
      converge();
      expect(text(bob)).toBe('red blue.! green');
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge();
      expect(text(bob)).toBe('red blue.!');
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      converge();
      expect(text(bob)).toBe('red blue.! green');
      await reopenMatches(bob);
    });

    test('typing that arrives before the paste shows in the pasted table on both peers', async () => {
      const { alice, bob } = await racedMove();
      expect(text(alice)).toBe(MOVED);
      expect(text(bob)).toBe(MOVED);
      await reopenMatches(bob);
    });

    test('typing that arrives after the paste shows in the pasted table on both peers', async () => {
      const room = await peers();
      room.pair.pause();
      const clipboard = cutScheduleB(room.alice);
      bobTypesIntoCutCell(room);
      pasteAt(room.alice, clipboard, 'Schedule A');
      room.flush();
      expect(text(room.alice)).toBe(MOVED.replace('Buildingw', 'Building'));
      room.pair.resume();
      room.converge();
      expect(text(room.alice)).toBe(MOVED);
      expect(text(room.bob)).toBe(MOVED);
      await reopenMatches(room.alice);
    });

    test('typing of a peer that reconnects after the paste shows in the pasted table', async () => {
      const room = await peers();
      const session = room.pair.bob.room.session;
      room.pair.pause();
      session.setTransportStatus('disconnected', 'transport-disconnected', 'test-drop');
      bobTypesIntoCutCell(room);
      const clipboard = cutScheduleB(room.alice);
      pasteAt(room.alice, clipboard, 'Schedule A');
      room.flush();
      session.setTransportStatus('ready');
      room.pair.resume();
      room.converge();
      expect(text(room.alice)).toBe(MOVED);
      expect(text(room.bob)).toBe(MOVED);
      await reopenMatches(room.bob);
    });

    test('undo and redo of the paste and the cut keep the peer typing', async () => {
      const { alice, bob, converge } = await racedMove();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge();
      expect(text(bob)).toBe(DELETED);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge();
      expect(text(bob)).toBe(START.replace('Building', 'Buildingw'));
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      converge();
      expect(text(alice)).toBe(MOVED);
      expect(text(bob)).toBe(MOVED);
      await reopenMatches(alice);
    });

    test('the cut and paste commands link the cut to its paste', async () => {
      const written: Promise<Record<string, string>>[] = [];
      const realm = window as unknown as Record<string, unknown>;
      const saved = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
      const savedItem = realm.ClipboardItem;
      realm.ClipboardItem = class {
        constructor(readonly items: Record<string, Blob | Promise<Blob>>) {}
      };
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          write: (items: { items: Record<string, Blob | Promise<Blob>> }[]) => {
            const entries = Object.entries(items[0]!.items);
            const result = Promise.all(
              entries.map(async ([type, value]) => [type, await (await value).text()] as const)
            ).then((pairs) => Object.fromEntries(pairs));
            written.push(result);
            return result.then(() => undefined);
          },
          writeText: async () => undefined,
        },
      });
      try {
        const room = await peers();
        room.pair.pause();
        selectScheduleB(room.alice);
        expect(room.alice.exec({ type: 'cut' }).ok).toBe(true);
        const flavours = await written[written.length - 1]!;
        expect(flavours['text/html']).toContain('data-docx-cut="');
        bobTypesIntoCutCell(room);
        room.pair.resume();
        room.flush();
        caretIn(room.alice, 'Schedule A');
        const pasted = room.alice.exec({
          type: 'paste',
          text: flavours['text/plain']!,
          html: flavours['text/html']!,
        });
        expect(pasted.ok).toBe(true);
        room.converge();
        expect(text(room.alice)).toBe(MOVED);
        expect(text(room.bob)).toBe(MOVED);
      } finally {
        realm.ClipboardItem = savedItem;
        if (saved) Object.defineProperty(navigator, 'clipboard', saved);
        else delete (navigator as { clipboard?: unknown }).clipboard;
      }
    });

    test('the peer undoes its typing after the move', async () => {
      const { alice, bob, converge } = await racedMove();
      expect(bob.exec({ type: 'undo' }).ok).toBe(true);
      converge();
      expect(text(alice)).toBe(MOVED.replace('Buildingw', 'Building'));
      expect(text(bob)).toBe(text(alice));
    });

    test('typing in a cut paragraph moves with its paste', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      alice.surface!.setSelection({
        anchor: { paragraphId: paragraphIn(alice, 'Text under A.'), offset: 0 },
        head: { paragraphId: paragraphIn(alice, 'Schedule B'), offset: 0 },
      });
      const clipboard = clipboardEvent(alice, 'cut');
      caretIn(bob, 'Text under A.', 4);
      bob.surface!.type('!');
      flush();
      pair.resume();
      flush();
      pasteAt(alice, clipboard, 'Text after B.');
      converge();
      expect(text(alice)).toContain('Text! under A.\nText after B.');
      expect(text(bob)).toBe(text(alice));
      await reopenMatches(bob);
    });

    test('a move of paragraphs down undoes and redoes one step at a time', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      alice.surface!.setSelection({
        anchor: { paragraphId: paragraphIn(alice, 'Schedule A'), offset: 0 },
        head: { paragraphId: paragraphIn(alice, 'Schedule B'), offset: 0 },
      });
      const clipboard = clipboardEvent(alice, 'cut');
      caretIn(bob, 'Text under A.', 4);
      bob.surface!.type('!');
      flush();
      pair.resume();
      flush();
      pasteAt(alice, clipboard, 'Text after B.');
      converge();
      const moved =
        'Schedule B\nItem\nLimit\nBuilding\n1,000\nSchedule A\nText! under A.\nText after B.';
      expect(text(bob)).toBe(moved);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge();
      expect(text(bob)).toBe('Schedule B\nItem\nLimit\nBuilding\n1,000\nText after B.');
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge();
      expect(text(bob)).toBe(START.replace('Text under', 'Text! under'));
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      expect(alice.exec({ type: 'redo' }).ok).toBe(true);
      converge();
      expect(text(alice)).toBe(moved);
      expect(text(bob)).toBe(moved);
      await reopenMatches(bob);
    });

    test('typing in a cell with a duplicate label stays in that cell after the move', async () => {
      const { pair, alice, bob, flush, converge } = await peers(LABELS);
      pair.pause();
      const clipboard = cutScheduleB(alice);
      // The third of four "Limit" cells: the first cell of the second row.
      caretIn(bob, 'Limit', 5, 2);
      bob.surface!.type('3');
      flush();
      pair.resume();
      flush();
      pasteAt(alice, clipboard, 'Schedule A');
      converge();
      const moved = 'Schedule B\nLimit\nLimit\nLimit3\nLimit\nSchedule A\nText after B.';
      expect(text(alice)).toBe(moved);
      expect(text(bob)).toBe(moved);
      await reopenMatches(bob);
    });

    test('typing in two cells moves with each cell, and a second paste carries nothing', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      const clipboard = cutScheduleB(alice);
      caretIn(bob, 'Item', 0);
      bob.surface!.type('>');
      caretIn(bob, '1,000', 5);
      bob.surface!.type('0');
      flush();
      pair.resume();
      flush();
      pasteAt(alice, clipboard, 'Schedule A');
      converge();
      const moved = 'Schedule B\n>Item\nLimit\nBuilding\n1,0000\nSchedule A';
      expect(text(alice).startsWith(moved)).toBe(true);
      pasteAt(alice, clipboard, 'Text after B.');
      converge();
      expect(text(bob)).toBe(text(alice));
      expect(text(alice).startsWith(moved)).toBe(true);
      expect(text(alice)).toContain('Schedule B\nItem\nLimit\nBuilding\n1,000\nText after B.');
      await reopenMatches(bob);
    });

    test('a delete and a paste of an earlier copy of the same text move no peer typing', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      selectScheduleB(alice);
      const copy = clipboardEvent(alice, 'copy');
      expect(copy.getData('text/html')).not.toContain('data-docx-cut');
      pair.pause();
      selectScheduleB(alice);
      alice.surface!.deleteSelection();
      bobTypesIntoCutCell({ pair, alice, bob, flush, converge });
      pair.resume();
      flush();
      pasteAt(alice, copy, 'Schedule A');
      converge();
      expect(text(alice)).toBe(MOVED.replace('Buildingw', 'Building'));
      expect(text(bob)).toBe(text(alice));
    });

    test('a delete and typing of the same text move no peer typing', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      selectScheduleB(alice);
      alice.surface!.deleteSelection();
      bobTypesIntoCutCell({ pair, alice, bob, flush, converge });
      pair.resume();
      flush();
      caretIn(alice, 'Text after B.', 0);
      alice.surface!.type('Building');
      converge();
      expect(text(alice)).toBe('Schedule A\nText under A.\nBuildingText after B.');
      expect(text(bob)).toBe(text(alice));
    });

    test('a paste of another copy of the cut text moves no peer typing', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      selectScheduleB(alice);
      const copy = clipboardEvent(alice, 'copy');
      pair.pause();
      cutScheduleB(alice);
      bobTypesIntoCutCell({ pair, alice, bob, flush, converge });
      pair.resume();
      flush();
      pasteAt(alice, copy, 'Schedule A');
      converge();
      expect(text(alice)).toBe(MOVED.replace('Buildingw', 'Building'));
      expect(text(bob)).toBe(text(alice));
    });

    test('a paste of a cut copy by the peer that did not cut moves no peer typing', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      const clipboard = cutScheduleB(alice);
      bobTypesIntoCutCell({ pair, alice, bob, flush, converge });
      pair.resume();
      flush();
      pasteAt(bob, clipboard, 'Schedule A');
      converge();
      expect(text(alice)).toBe(MOVED.replace('Buildingw', 'Building'));
      expect(text(bob)).toBe(text(alice));
    });

    test('a paste of other text after a cut leaves the peer typing deleted', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      alice.surface!.setSelection({
        anchor: { paragraphId: paragraphIn(alice, 'Text under A.'), offset: 0 },
        head: { paragraphId: paragraphIn(alice, 'Text under A.'), offset: 4 },
      });
      const other = clipboardEvent(alice, 'copy');
      pair.pause();
      cutScheduleB(alice);
      bobTypesIntoCutCell({ pair, alice, bob, flush, converge });
      pair.resume();
      flush();
      pasteAt(alice, other, 'Schedule A');
      converge();
      expect(text(alice)).not.toContain('w');
      expect(text(bob)).toBe(text(alice));
    });
  });
}
