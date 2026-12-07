/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A cut and its paste move content, while a peer types into that content before the cut
// reaches it. Alice cuts a heading paragraph (`w:p`, CT_P, ECMA-376 Part 1 §17.3.1.22) and the
// table under it (`w:tbl`, CT_Tbl, §17.4.37), and Bob types into a paragraph in one of its
// cells (`w:tc`, CT_Tc, §17.4.65). Alice's paste shows Bob's typing in the pasted table on
// both participants, through undo, redo, and save and reopen.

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
const BODY =
  p('Schedule A') +
  p('Text under A.') +
  p('Schedule B') +
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr>${cell('Item')}${cell('Limit')}</w:tr><w:tr>${cell('Building')}${cell('1,000')}</w:tr></w:tbl>` +
  p('Text after B.');

const text = (editor: Editor) => editor.surface!.session.bodyText();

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

function paragraphIn(editor: Editor, text: string): string {
  const surface = editor.surface!;
  const id = surface.session
    .paragraphIds()
    .find((paragraphId) => paragraphTextFromLayout(surface.layout(), paragraphId) === text);
  if (!id) throw new Error(`no paragraph ${text}`);
  return id;
}

function caretIn(editor: Editor, text: string, offset = 0) {
  const id = paragraphIn(editor, text);
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset },
    head: { paragraphId: id, offset },
  });
}

function cutScheduleB(editor: Editor) {
  editor.surface!.setSelection({
    anchor: { paragraphId: paragraphIn(editor, 'Schedule B'), offset: 0 },
    head: { paragraphId: paragraphIn(editor, 'Text after B.'), offset: 0 },
  });
  const copied = editor.surface!.copyFlavours();
  expect(editor.exec({ type: 'cut' }).ok).toBe(true);
  return copied;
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

/** Alice cuts Schedule B and its table while Bob types after "Building"; then she pastes. */
async function racedMove() {
  const room = await peers();
  room.pair.pause();
  const copied = cutScheduleB(room.alice);
  caretIn(room.bob, 'Building', 8);
  room.bob.surface!.type('w');
  room.flush();
  room.pair.resume();
  room.flush();
  caretIn(room.alice, 'Schedule A');
  expect(room.alice.surface!.pasteRich(copied.text, copied.html)).toBe(true);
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

    test('typing in a table a peer cuts shows in the pasted table on both peers', async () => {
      const { alice, bob } = await racedMove();
      expect(text(alice)).toBe(MOVED);
      expect(text(bob)).toBe(MOVED);
      await reopenMatches(bob);
    });

    test('undo and redo of the paste and the cut keep the peer typing', async () => {
      const { alice, bob, converge } = await racedMove();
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
      const id = paragraphIn(alice, 'Text under A.');
      alice.surface!.setSelection({
        anchor: { paragraphId: id, offset: 0 },
        head: { paragraphId: paragraphIn(alice, 'Schedule B'), offset: 0 },
      });
      const copied = alice.surface!.copyFlavours();
      expect(alice.exec({ type: 'cut' }).ok).toBe(true);
      caretIn(bob, 'Text under A.', 4);
      bob.surface!.type('!');
      flush();
      pair.resume();
      flush();
      caretIn(alice, 'Text after B.');
      expect(alice.surface!.pasteRich(copied.text, copied.html)).toBe(true);
      converge();
      expect(text(alice)).toContain('Text! under A.\nText after B.');
      expect(text(bob)).toBe(text(alice));
      await reopenMatches(bob);
    });

    test('typing in two cells moves with each cell, and a second paste carries nothing', async () => {
      const { pair, alice, bob, flush, converge } = await peers();
      pair.pause();
      const copied = cutScheduleB(alice);
      caretIn(bob, 'Item', 0);
      bob.surface!.type('>');
      caretIn(bob, '1,000', 5);
      bob.surface!.type('0');
      flush();
      pair.resume();
      flush();
      caretIn(alice, 'Schedule A');
      expect(alice.surface!.pasteRich(copied.text, copied.html)).toBe(true);
      converge();
      const moved = 'Schedule B\n>Item\nLimit\nBuilding\n1,0000\nSchedule A';
      expect(text(alice).startsWith(moved)).toBe(true);
      caretIn(alice, 'Text after B.');
      expect(alice.surface!.pasteRich(copied.text, copied.html)).toBe(true);
      converge();
      expect(text(bob)).toBe(text(alice));
      expect(text(alice).startsWith(moved)).toBe(true);
      expect(text(alice)).toContain('Schedule B\nItem\nLimit\nBuilding\n1,000\nText after B.');
      await reopenMatches(bob);
    });

    test('a paste of other text after a deletion leaves the peer typing deleted', async () => {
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
      cutScheduleB(alice);
      caretIn(bob, 'Building', 8);
      bob.surface!.type('w');
      flush();
      pair.resume();
      flush();
      caretIn(alice, 'Schedule A');
      expect(alice.surface!.pasteRich(other.text, other.html)).toBe(true);
      converge();
      expect(text(alice)).not.toContain('w');
      expect(text(bob)).toBe(text(alice));
    });
  });
}
