/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Alice moves the text of a table cell (`w:tc`, CT_Tc, ECMA-376 Part 1 §17.4.65) into the
// paragraph before the table in one edit, as a drag does, and then deletes the table (`w:tbl`,
// CT_Tbl, §17.4.37). Bob types in front of the first character of that cell at the same time.
// When his typing reaches Alice after her delete, also on reconnect, it shows in front of the
// moved text on both peers, through undo and redo, and after save and reopen. Typing that
// Alice saw before she deleted the table stays deleted. Typing into an empty cell has no character to follow
// and shows nowhere.

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import type { OoxmlNode, OoxmlPackage } from '@docx-editor.dev/core/store';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';
import { loadPackage } from './document-support.ts';

let harness: ReturnType<typeof createPeerHarness>;
afterEach(() => {
  harness.cleanup();
  setSystemTime();
});

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so each action is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

const p = (text: string) => `<w:p>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
const table = (cell: string) =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr><w:tc>${p(cell)}</w:tc></w:tr></w:tbl>`;
const doc = (cell = 'Building') =>
  zipDocument(p('Intro') + table(cell) + p('After') + '<w:sectPr/>');

function paragraphs(pkg: OoxmlPackage): string[] {
  const texts: string[] = [];
  walk(pkg.parts.get(pkg.mainDocumentPart)!.root, (node: OoxmlNode) => {
    if (node.kind === 'paragraph') texts.push(nodeText(node));
  });
  return texts;
}

const shown = (peer: Peer) => paragraphs(harness.packageOf(peer));
const reopened = (peer: Peer) =>
  paragraphs(loadPackage(writeOoxmlPackage(harness.packageOf(peer))));

function tableId(peer: Peer): string {
  let id: string | null = null;
  walk(harness.packageOf(peer).parts.get('/word/document.xml')!.root, (node) => {
    if (id === null && node.kind === 'table') id = node.id;
  });
  if (id === null) throw new Error('no table');
  return id;
}

/** Alice moves the cell's text to the end of "Intro" in one edit, as a drag does. */
function moveCellText(alice: Peer, length = 'Building'.length): void {
  const intro = harness.paragraphIdAt(alice, 0);
  const cell = harness.paragraphIdAt(alice, 1);
  harness.apply(alice, [
    { op: 'deleteText', paragraphId: cell, start: 0, end: length },
    { op: 'insertText', paragraphId: intro, offset: 'Intro'.length, text: 'Building' },
  ]);
}

function deleteTable(alice: Peer): void {
  harness.apply(alice, [{ op: 'deleteBlock', blockId: tableId(alice) }]);
}

function bobTypes(bob: Peer, cell: string): void {
  harness.apply(bob, [{ op: 'insertText', paragraphId: cell, offset: 0, text: '>' }]);
}

/**
 * When Bob's typing reaches Alice: after her delete, or when Bob reconnects after it. Typing
 * that reaches her before the delete is typing she saw.
 */
type Delivery = 'after the move' | 'after the delete' | 'on reconnect';
const DELIVERIES: readonly Delivery[] = ['after the delete', 'on reconnect'];

/** Bob types in front of "Building" while Alice moves it out of the cell and deletes the table. */
async function raced(delivery: Delivery) {
  const pair = await harness.pair(doc());
  const { alice, bob, pause, resume } = pair;
  const cell = harness.paragraphIdAt(alice, 1);
  pause();
  if (delivery === 'on reconnect')
    bob.room.session.setTransportStatus('disconnected', 'transport-disconnected', 'test-drop');
  bobTypes(bob, cell);
  moveCellText(alice);
  if (delivery === 'after the move') resume();
  later();
  deleteTable(alice);
  if (delivery === 'on reconnect') bob.room.session.setTransportStatus('ready');
  resume();
  harness.expectConverged(alice, bob);
  return pair;
}

const MOVED = ['Intro>Building', 'After'];

for (const order of [
  { alice: 1, bob: 2 },
  { alice: 2, bob: 1 },
]) {
  describe(`client ids alice ${order.alice}, bob ${order.bob}`, () => {
    beforeEach(() => {
      harness = createPeerHarness(
        `deleted-table-leading-typing-${order.alice}`,
        { offlineEditing: true },
        order
      );
    });

    for (const delivery of DELIVERIES) {
      test(`typing that arrives ${delivery} shows in front of the moved text`, async () => {
        const { alice, bob } = await raced(delivery);
        expect(shown(alice)).toEqual(MOVED);
        expect(shown(bob)).toEqual(MOVED);
        const late = await harness.join(alice, 'carol');
        expect(shown(late)).toEqual(MOVED);
        expect(reopened(bob)).toEqual(MOVED);
      });
    }

    test('an undo and a redo of the table delete keep the typing on both peers', async () => {
      const { alice, bob } = await raced('after the delete');
      later();
      expect(alice.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(shown(alice)).toEqual(['IntroBuilding', '>', 'After']);
      expect(shown(bob)).toEqual(['IntroBuilding', '>', 'After']);
      later();
      expect(alice.room.session.redo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(shown(alice)).toEqual(MOVED);
      expect(shown(bob)).toEqual(MOVED);
      expect(reopened(alice)).toEqual(MOVED);
    });

    test('an undo and a redo of the typing follow the moved text on both peers', async () => {
      const { alice, bob } = await raced('after the delete');
      later();
      expect(bob.room.session.undo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(shown(alice)).toEqual(['IntroBuilding', 'After']);
      later();
      expect(bob.room.session.redo()).toBe(true);
      harness.expectConverged(alice, bob);
      expect(shown(alice)).toEqual(MOVED);
      expect(shown(bob)).toEqual(MOVED);
      const late = await harness.join(alice, 'carol');
      expect(shown(late)).toEqual(MOVED);
    });

    test('typing that reaches Alice after the move and before the delete stays deleted', async () => {
      const { alice, bob } = await raced('after the move');
      expect(shown(alice)).toEqual(['IntroBuilding', 'After']);
      expect(shown(bob)).toEqual(['IntroBuilding', 'After']);
      expect(shown(await harness.join(alice, 'carol'))).toEqual(['IntroBuilding', 'After']);
    });

    test('typing that Alice saw before the move stays deleted', async () => {
      const { alice, bob } = await harness.pair(doc());
      const cell = harness.paragraphIdAt(alice, 1);
      bobTypes(bob, cell);
      const intro = harness.paragraphIdAt(alice, 0);
      harness.apply(alice, [
        { op: 'deleteText', paragraphId: cell, start: 1, end: 1 + 'Building'.length },
        { op: 'insertText', paragraphId: intro, offset: 'Intro'.length, text: 'Building' },
      ]);
      later();
      deleteTable(alice);
      harness.expectConverged(alice, bob);
      expect(shown(alice)).toEqual(['IntroBuilding', 'After']);
      expect(shown(bob)).toEqual(['IntroBuilding', 'After']);
      expect(shown(await harness.join(alice, 'carol'))).toEqual(['IntroBuilding', 'After']);
    });

    test('typing in front of a cell whose table is deleted without a move stays deleted', async () => {
      const { alice, bob, pause, resume } = await harness.pair(doc());
      pause();
      bobTypes(bob, harness.paragraphIdAt(bob, 1));
      deleteTable(alice);
      resume();
      harness.expectConverged(alice, bob);
      expect(shown(alice)).toEqual(['Intro', 'After']);
      expect(shown(bob)).toEqual(['Intro', 'After']);
    });

    test('typing into an empty cell of a deleted table shows nowhere', async () => {
      const { alice, bob, pause, resume } = await harness.pair(doc(''));
      pause();
      bobTypes(bob, harness.paragraphIdAt(bob, 1));
      deleteTable(alice);
      resume();
      harness.expectConverged(alice, bob);
      expect(shown(alice)).toEqual(['Intro', 'After']);
      expect(shown(bob)).toEqual(['Intro', 'After']);
      expect(shown(await harness.join(alice, 'carol'))).toEqual(['Intro', 'After']);
    });
  });
}
