/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/

// A room of three participants who edit paragraphs of plain text, for concurrent edit tests.

import { expect, setSystemTime } from 'bun:test';
import * as Y from 'yjs';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlElement,
  type OoxmlPackage,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import {
  BODY,
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const cleanups: (() => void)[] = [];
/** Close every room that a test opened, and set the clock back. Call it after each test. */
export function closeTextRooms(): void {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  setSystemTime();
}

let now = 1_800_000_000_000;
/** Move past the shared undo manager's capture window, so the next edit is its own step. */
function later(): void {
  now += 2_000;
  setSystemTime(new Date(now));
}

/** The client IDs of the three participants, in each order. */
export const CLIENT_ORDERS = [
  { alice: 10, bob: 20, carol: 30 },
  { alice: 10, bob: 30, carol: 20 },
  { alice: 20, bob: 10, carol: 30 },
  { alice: 20, bob: 30, carol: 10 },
  { alice: 30, bob: 10, carol: 20 },
  { alice: 30, bob: 20, carol: 10 },
];

const paragraphsOf = (pkg: OoxmlPackage): OoxmlElement[] => {
  const found: OoxmlElement[] = [];
  walk(pkg.parts.get('/word/document.xml')!.root, (node) => {
    if (node.kind !== 'textValue' && node.localName === 'p') found.push(node);
  });
  return found;
};
const linesOf = (pkg: OoxmlPackage): string[] => paragraphsOf(pkg).map(nodeText);

/** Give every participant what the others wrote, twice: a repair can write once more. */
export function exchange(peers: readonly Peer[]): void {
  for (let round = 0; round < 2; round += 1)
    for (const from of peers)
      for (const to of peers)
        if (from !== to) Y.applyUpdate(to.ydoc, Y.encodeStateAsUpdate(from.ydoc), 'relay');
}

/** Open a room of three participants with one run of text in each paragraph. */
export async function openTextRoom(
  name: string,
  ids: Readonly<Record<string, number>>,
  paragraphs: readonly string[]
) {
  const harness = createPeerHarness(name, { offlineEditing: true }, ids);
  cleanups.push(harness.cleanup);
  const body = paragraphs.map((text) =>
    text ? `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>` : '<w:p></w:p>'
  );
  const { alice, bob, pause } = await harness.pair(zipDocument(`${body.join('')}<w:sectPr/>`));
  const carol = await harness.joinDetached(alice, 'carol');
  const id = (peer: Peer, index: number): string =>
    paragraphsOf(harness.packageOf(peer))[index]!.id;
  const apply = (peer: Peer, op: TreeDocOp): void => {
    later();
    harness.apply(peer, [op], BODY);
  };
  return {
    alice,
    bob,
    carol,
    harness,
    pause,
    lines: (peer: Peer) => linesOf(harness.packageOf(peer)),
    expectLines: (lines: readonly string[], ...others: Peer[]): void => {
      for (const peer of [alice, bob, carol, ...others]) {
        expect(peer.room.session.status()).toBe('ready');
        harness.expectConverged(alice, peer);
        expect(linesOf(harness.packageOf(peer))).toEqual([...lines]);
        const reopened = readOoxmlPackage(writeOoxmlPackage(harness.packageOf(peer)));
        if (!reopened.ok) throw new Error(reopened.reason);
        expect(linesOf(reopened.package)).toEqual([...lines]);
      }
    },
    type: (peer: Peer, index: number, offset: number, text: string) =>
      apply(peer, { op: 'insertText', paragraphId: id(peer, index), offset, text }),
    remove: (peer: Peer, index: number, start: number, end: number) =>
      apply(peer, { op: 'deleteText', paragraphId: id(peer, index), start, end }),
    removeParagraph: (peer: Peer, index: number) =>
      apply(peer, { op: 'deleteBlock', blockId: id(peer, index) }),
    split: (peer: Peer, index: number, offset: number) =>
      apply(peer, { op: 'splitParagraph', paragraphId: id(peer, index), offset }),
    join: (peer: Peer, index: number) =>
      apply(peer, {
        op: 'joinParagraphs',
        firstId: id(peer, index),
        secondId: id(peer, index + 1),
      }),
    /** Type over a selection from `start` to offset `end` of the next paragraph. */
    replaceAcross: (peer: Peer, index: number, start: number, end: number, text: string) => {
      later();
      const [firstId, secondId] = [id(peer, index), id(peer, index + 1)];
      const length = linesOf(harness.packageOf(peer))[index]!.length;
      const ops: TreeDocOp[] = [
        { op: 'deleteText', paragraphId: firstId, start, end: length },
        { op: 'deleteText', paragraphId: secondId, start: 0, end },
        { op: 'joinParagraphs', firstId, secondId },
        { op: 'insertText', paragraphId: firstId, offset: start, text },
      ];
      harness.apply(peer, ops, BODY);
    },
    undo: (peer: Peer) => {
      later();
      expect(peer.room.session.undo()).toBe(true);
    },
    redo: (peer: Peer) => {
      later();
      expect(peer.room.session.redo()).toBe(true);
    },
  };
}
