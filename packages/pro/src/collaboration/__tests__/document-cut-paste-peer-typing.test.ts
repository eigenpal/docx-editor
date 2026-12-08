/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A cut and its paste move content while a peer types into that content. Alice cuts a heading
// paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22) and the table under it (`w:tbl`,
// CT_Tbl, §17.4.37). Bob types into a paragraph in one of its cells (`w:tc`, CT_Tc, §17.4.65).
// Alice's paste of her own cut shows Bob's typing in the pasted table on both peers: before
// and after the typing reaches her, through undo, redo, and save and reopen. A paste of other
// content with the same text does not take the typing.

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
const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;
const table = (first: string) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${cell('Item')}${cell('Limit')}</w:tr><w:tr>${cell(first)}${cell('1,000')}</w:tr></w:tbl>`;
const BODY =
  p('Schedule A') + p('Text under A.') + p('Schedule B') + table('Building') + p('Text after B.');
// A copy of Schedule B with the same text, so text cannot tell the cut content from it.
const TWIN_BODY = BODY + p('Schedule B') + table('Building') + p('End.');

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

function paragraphsIn(editor: Editor, text: string): string[] {
  const surface = editor.surface!;
  return surface.session
    .paragraphIds()
    .filter((paragraphId) => paragraphTextFromLayout(surface.layout(), paragraphId) === text);
}

function paragraphIn(editor: Editor, text: string, index = 0): string {
  const id = paragraphsIn(editor, text)[index];
  if (!id) throw new Error(`no paragraph ${text}`);
  return id;
}

function caretIn(editor: Editor, text: string, offset = 0, index = 0) {
  const id = paragraphIn(editor, text, index);
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset },
    head: { paragraphId: id, offset },
  });
}

/** Select from one paragraph's start to another's start, and return the copy of it. */
function selectFrom(editor: Editor, from: string, to: string, index = 0) {
  editor.surface!.setSelection({
    anchor: { paragraphId: paragraphIn(editor, from, index), offset: 0 },
    head: { paragraphId: paragraphIn(editor, to), offset: 0 },
  });
  return editor.surface!.copyFlavours();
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

/** What the last cut put on the clipboard. */
let lastCut: { text: string; html: string } | null = null;

/** Cut Schedule B and its table; returns what the cut put on the clipboard. */
async function cutScheduleB(editor: Editor) {
  selectFrom(editor, 'Schedule B', 'Text after B.');
  lastCut = await clipboardWriteOf(() => expect(editor.exec({ type: 'cut' }).ok).toBe(true));
  return lastCut;
}

function pasteAt(editor: Editor, copied: { text: string; html: string | null }, at: string) {
  caretIn(editor, at);
  expect(editor.surface!.pasteRich(copied.text, copied.html)).toBe(true);
}

const MOVED = 'Schedule B\nItem\nLimit\nBuildingw\n1,000\nSchedule A\nText under A.\nText after B.';
const START = 'Schedule A\nText under A.\nSchedule B\nItem\nLimit\nBuilding\n1,000\nText after B.';

async function reopenMatches(editor: Editor) {
  const reopened = mount({ document: new Uint8Array(await editor.save()) });
  expect(text(reopened)).toBe(text(editor));
  expect(saveReopenDigest(reopened.surface!.session.currentPackage())).toEqual(
    saveReopenDigest(editor.surface!.session.currentPackage())
  );
}

/**
 * Alice cuts Schedule B and its table while Bob types after "Building". Then she pastes it
 * above Schedule A, after Bob's typing reached her (`late` false) or before it did.
 */
async function racedMove(late = false) {
  const room = await peers();
  room.pair.pause();
  const copied = await cutScheduleB(room.alice);
  caretIn(room.bob, 'Building', 8);
  room.bob.surface!.type('w');
  room.flush();
  if (!late) {
    room.pair.resume();
    room.flush();
  }
  pasteAt(room.alice, copied, 'Schedule A');
  if (late) {
    room.flush();
    room.pair.resume();
  }
  room.converge();
  return room;
}

const PREFIXED = MOVED.replace('Buildingw', 'Zding');
// The second cell of the last row has the same text as the first.
const TWIN_CELLS_BODY = BODY.replace(cell('1,000'), cell('Building'));

/**
 * Alice cuts Schedule B and its table while Bob replaces "Buil" at the start of the
 * `index`th "Building" cell with "Z". Then she pastes it above Schedule A, after Bob's edit
 * reached her (`late` false) or before it did.
 */
async function racedPrefix(late: boolean, body = BODY, index = 0, prefix = 'Buil') {
  const room = await peers(body);
  room.pair.pause();
  const copied = await cutScheduleB(room.alice);
  const id = paragraphIn(room.bob, prefix + 'ding', index);
  room.bob.surface!.setSelection({
    anchor: { paragraphId: id, offset: 0 },
    head: { paragraphId: id, offset: prefix.length },
  });
  room.bob.surface!.type('Z');
  room.flush();
  if (!late) {
    room.pair.resume();
    room.flush();
  }
  pasteAt(room.alice, copied, 'Schedule A');
  if (late) {
    room.flush();
    room.pair.resume();
  }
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
        `cut-paste-peer-typing-${order.alice}`,
        { offlineEditing: true },
        order
      );
    });

    for (const late of [false, true]) {
      const when = late ? 'after the paste' : 'before the paste';
      test(`typing that reaches the cutter ${when} shows in the pasted table`, async () => {
        const { alice, bob } = await racedMove(late);
        expect(text(alice)).toBe(MOVED);
        expect(text(bob)).toBe(MOVED);
        await reopenMatches(bob);
        await reopenMatches(alice);
      });

      test(`undo and redo of the paste and the cut keep typing delivered ${when}`, async () => {
        const { alice, bob, converge } = await racedMove(late);
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        converge();
        expect(text(bob)).toBe('Schedule A\nText under A.\nText after B.');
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

      test(`the peer undoes typing delivered ${when}`, async () => {
        const { alice, bob, converge } = await racedMove(late);
        expect(bob.exec({ type: 'undo' }).ok).toBe(true);
        converge();
        expect(text(alice)).toBe(MOVED.replace('Buildingw', 'Building'));
        expect(text(bob)).toBe(text(alice));
      });
    }

    test('typing after the paste goes into the pasted table', async () => {
      const { alice, bob, converge } = await racedMove();
      caretIn(bob, 'Buildingw', 9);
      bob.surface!.type('x');
      converge();
      expect(text(alice)).toBe(MOVED.replace('Buildingw', 'Buildingwx'));
      expect(text(bob)).toBe(text(alice));
    });

    test('a peer replaces the end of a cut cell while the cut travels', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      const copied = await cutScheduleB(alice);
      const id = paragraphIn(bob, 'Building');
      bob.surface!.setSelection({
        anchor: { paragraphId: id, offset: 5 },
        head: { paragraphId: id, offset: 8 },
      });
      bob.surface!.type('Z');
      flush();
      pasteAt(alice, copied, 'Schedule A');
      flush();
      pair.resume();
      converge();
      expect(text(alice)).toBe(MOVED.replace('Buildingw', 'BuildZ'));
      expect(text(bob)).toBe(text(alice));
      await reopenMatches(bob);
    });

    for (const late of [false, true]) {
      const when = late ? 'after the paste' : 'before the paste';
      test(`a peer replaces the start of a cut cell, delivered ${when}`, async () => {
        const { alice, bob } = await racedPrefix(late);
        expect(text(alice)).toBe(PREFIXED);
        expect(text(bob)).toBe(PREFIXED);
        await reopenMatches(bob);
        await reopenMatches(alice);
      });

      test(`undo and redo keep a replaced cell start delivered ${when}`, async () => {
        const { alice, bob, converge } = await racedPrefix(late);
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        converge();
        expect(text(bob)).toBe('Schedule A\nText under A.\nText after B.');
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        converge();
        expect(text(bob)).toBe(START.replace('Building', 'Zding'));
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        converge();
        expect(alice.exec({ type: 'redo' }).ok).toBe(true);
        converge();
        expect(text(alice)).toBe(PREFIXED);
        expect(text(bob)).toBe(PREFIXED);
        await reopenMatches(alice);
        expect(bob.exec({ type: 'undo' }).ok).toBe(true);
        converge();
        expect(text(alice)).toBe(MOVED.replace('Buildingw', 'Building'));
        expect(text(bob)).toBe(text(alice));
        expect(bob.exec({ type: 'redo' }).ok).toBe(true);
        converge();
        expect(text(alice)).toBe(PREFIXED);
        expect(text(bob)).toBe(text(alice));
      });

      test(`a replaced start of one of two same-text cells, delivered ${when}`, async () => {
        const { alice, bob } = await racedPrefix(late, TWIN_CELLS_BODY, 1);
        const expected = MOVED.replace('Buildingw\n1,000', 'Building\nZding');
        expect(text(alice)).toBe(expected);
        expect(text(bob)).toBe(expected);
        await reopenMatches(bob);
      });
    }

    test('a long replacement still follows its surviving suffix', async () => {
      const prefix = 'b'.repeat(100);
      const body = BODY.replace('Building', prefix + 'ding');
      const { alice, bob } = await racedPrefix(true, body, 0, prefix);
      expect(text(alice)).toBe(PREFIXED);
      expect(text(bob)).toBe(PREFIXED);
      await reopenMatches(bob);
    });

    test('a peer replaces the plain start of a cell with formatted text after it', async () => {
      const mixed = BODY.replace(
        '<w:p><w:r><w:t>Building</w:t></w:r></w:p>',
        '<w:p><w:r><w:t>Buil</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>ding</w:t></w:r></w:p>'
      );
      const { alice, bob } = await racedPrefix(true, mixed);
      expect(text(alice)).toBe(PREFIXED);
      expect(text(bob)).toBe(PREFIXED);
      await reopenMatches(alice);
    });

    test('typing at the start of a cut cell shows in the pasted cell', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      const copied = await cutScheduleB(alice);
      caretIn(bob, 'Item', 0);
      bob.surface!.type('>');
      caretIn(bob, '1,000', 5);
      bob.surface!.type('0');
      flush();
      pasteAt(alice, copied, 'Schedule A');
      flush();
      pair.resume();
      converge();
      expect(text(alice).startsWith('Schedule B\n>Item\nLimit\nBuilding\n1,0000\nSchedule A')).toBe(
        true
      );
      expect(text(bob)).toBe(text(alice));
      await reopenMatches(bob);
    });

    test('a second paste of the same cut does not show the typing twice', async () => {
      const { alice, bob, converge } = await racedMove(true);
      const copied = { text: '', html: null as string | null };
      Object.assign(copied, selectFrom(alice, 'Schedule B', 'Schedule A'));
      // The first paste's copy is still on the clipboard; paste it again at the end.
      pasteAt(alice, copied, 'Text after B.');
      converge();
      expect(text(alice).match(/Buildingw/g)?.length).toBe(2);
      expect(text(bob)).toBe(text(alice));
    });

    test('a repeated paste of the cut shows the typing once', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      const copied = await cutScheduleB(alice);
      caretIn(bob, 'Building', 8);
      bob.surface!.type('w');
      flush();
      pasteAt(alice, copied, 'Schedule A');
      pasteAt(alice, copied, 'Text after B.');
      flush();
      pair.resume();
      converge();
      expect(text(alice).match(/Buildingw/g)?.length).toBe(1);
      expect(text(alice).match(/Building/g)?.length).toBe(2);
      expect(text(bob)).toBe(text(alice));
      await reopenMatches(bob);
    });

    test('typing after formatted cut text shows in the pasted cell', async () => {
      const mixed = BODY.replace(
        '<w:p><w:r><w:t>Building</w:t></w:r></w:p>',
        '<w:p><w:r><w:t>Buil</w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>ding</w:t></w:r></w:p>'
      );
      const { pair, alice, bob, flush, converge } = await peers(mixed);
      pair.pause();
      const copied = await cutScheduleB(alice);
      caretIn(bob, 'Building', 8);
      bob.surface!.type('w');
      flush();
      pasteAt(alice, copied, 'Schedule A');
      flush();
      pair.resume();
      converge();
      expect(text(alice)).toBe(MOVED);
      expect(text(bob)).toBe(MOVED);
      const saved = new TextDecoder().decode(
        (await import('fflate')).unzipSync(new Uint8Array(await bob.save()))['word/document.xml']!
      );
      expect(saved).toMatch(/<w:b\/>(?:(?!<\/w:r>).)*<w:t>dingw?<\/w:t>/s);
      await reopenMatches(alice);
    });

    test('a paste after an undo of the first paste still moves the typing', async () => {
      const { alice, bob, converge } = await racedMove(true);
      const copied = await (async () => {
        // The cut's copy is still on the clipboard: paste it at the end instead.
        expect(alice.exec({ type: 'undo' }).ok).toBe(true);
        converge();
        return lastCut!;
      })();
      pasteAt(alice, copied, 'Text after B.');
      converge();
      expect(text(alice)).toBe(
        'Schedule A\nText under A.\nSchedule B\nItem\nLimit\nBuildingw\n1,000\nText after B.'
      );
      expect(text(bob)).toBe(text(alice));
      await reopenMatches(bob);
    });

    test('a paste after an undo of the cut copies the restored content', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      const copied = await cutScheduleB(alice);
      caretIn(bob, 'Building', 8);
      bob.surface!.type('w');
      flush();
      pair.resume();
      converge();
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge();
      expect(text(bob)).toBe(START.replace('Building', 'Buildingw'));
      pasteAt(alice, copied, 'Schedule A');
      converge();
      // The restored table keeps the typing; the paste is a copy of the clipboard.
      expect(text(alice)).toBe(
        'Schedule B\nItem\nLimit\nBuilding\n1,000\n' + START.replace('Building', 'Buildingw')
      );
      expect(text(bob)).toBe(text(alice));
    });

    test('a paste of other content with the same text does not take the typing', async () => {
      const { pair, alice, bob, flush, converge } = await peers(TWIN_BODY);
      // A copy of the second Schedule B, with the same text as the first.
      const twin = selectFrom(alice, 'Schedule B', 'End.', 1);
      pair.pause();
      await cutScheduleB(alice);
      caretIn(bob, 'Building', 8);
      bob.surface!.type('w');
      flush();
      pasteAt(alice, twin, 'Schedule A');
      flush();
      pair.resume();
      converge();
      expect(text(alice)).not.toContain('Buildingw');
      expect(text(alice).match(/Building/g)?.length).toBe(2);
      expect(text(bob)).toBe(text(alice));
      // Undo of the paste and the cut shows the typing where it was typed.
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      expect(alice.exec({ type: 'undo' }).ok).toBe(true);
      converge();
      expect(text(bob)).toContain('Schedule B\nItem\nLimit\nBuildingw\n1,000\nText after B.');
      expect(text(bob).match(/Building/g)?.length).toBe(2);
    });

    test('a paste of other text after the cut leaves the typing out', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      const other = (() => {
        const id = paragraphIn(alice, 'Text under A.');
        alice.surface!.setSelection({
          anchor: { paragraphId: id, offset: 0 },
          head: { paragraphId: id, offset: 4 },
        });
        return alice.surface!.copyFlavours();
      })();
      pair.pause();
      await cutScheduleB(alice);
      caretIn(bob, 'Building', 8);
      bob.surface!.type('w');
      flush();
      pair.resume();
      flush();
      pasteAt(alice, other, 'Schedule A');
      converge();
      expect(text(alice)).not.toContain('w');
      expect(text(bob)).toBe(text(alice));
    });
  });
}
