/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A block content control (`sdt`, ECMA-376 Part 1 §17.5.2.29, `CT_SdtBlock`) that one peer
// removes, keeping its content, while another peer adds a paragraph or a table inside its
// `sdtContent` (§17.5.2.34, `CT_SdtContentBlock`). The added block stays where the control was,
// on every peer, in both client orders: through offline edits and reconnect, late joiners, a
// reload from the saved room state, undo and redo on each side, and save and reopen. A control
// deleted together with its content takes the added block with it, as a deleted table does.

import { afterEach, describe, expect, test } from 'bun:test';
import type { OoxmlNode, TreeDocOp } from '@docx-editor.dev/core/store';
import { writeOoxmlPackage } from '@docx-editor.dev/core/store';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';
import { loadPackage, saveReopenDigest } from './document-support.ts';

const harnesses: ReturnType<typeof createPeerHarness>[] = [];
afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.cleanup();
});

const ORDERS = [
  { label: 'alice has the lower client ID', ids: { alice: 10, bob: 20, carol: 30 } },
  { label: 'alice has the higher client ID', ids: { alice: 20, bob: 10, carol: 30 } },
] as const;

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const CONTROL = `<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent>${p('S1')}${p('S2')}</w:sdtContent></w:sdt>`;
const DOCUMENT = zipDocument(p('Before') + CONTROL + p('After') + '<w:sectPr/>');

function harnessWith(ids: Readonly<Record<string, number>>) {
  const harness = createPeerHarness('unwrapped-control-content', { offlineEditing: true }, ids);
  harnesses.push(harness);
  return harness;
}

/** The body as a peer shows it: paragraphs by text, a table as `[T]`, a control by content. */
function shape(node: OoxmlNode): unknown {
  if (node.kind === 'textValue') return null;
  if (node.kind === 'paragraph') return nodeText(node);
  if (node.localName === 'tbl') return '[T]';
  const children = node.children.map(shape).filter((child) => child !== null);
  if (node.localName === 'sdt') return { control: children.flat() };
  return children.flat();
}

const view = (peer: Peer) => shape(peer.store.bodyStore().part.root);

function idsOf(peer: Peer, localName: string): string[] {
  const found: string[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.localName === localName) found.push(node.id);
    node.children.forEach(visit);
  };
  visit(peer.store.bodyStore().part.root);
  return found;
}

function paragraph(peer: Peer, text: string): string {
  let found: string | null = null;
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'paragraph' && nodeText(node) === text) found ??= node.id;
    node.children.forEach(visit);
  };
  visit(peer.store.bodyStore().part.root);
  if (found === null) throw new Error(`no paragraph ${text}`);
  return found;
}

/** Enter at the end of `after`, then type NEW in the new paragraph. */
function addParagraph(harness: ReturnType<typeof harnessWith>, peer: Peer, after: string) {
  harness.apply(peer, [{ op: 'splitParagraph', paragraphId: paragraph(peer, after), offset: 2 }]);
  harness.apply(peer, [
    { op: 'insertText', paragraphId: paragraph(peer, ''), offset: 0, text: 'NEW' },
  ]);
}

const unwrap = (peer: Peer): TreeDocOp[] => [
  { op: 'removeContentControl', controlId: idsOf(peer, 'sdt')[0]!, keepContent: true },
];

/** The ops a range delete from the start of S1 to the end of S2 commits. */
const deleteAllText = (peer: Peer): TreeDocOp[] => [
  { op: 'deleteText', paragraphId: paragraph(peer, 'S1'), start: 0, end: 2 },
  { op: 'deleteText', paragraphId: paragraph(peer, 'S2'), start: 0, end: 2 },
  { op: 'removeContentControl', controlId: idsOf(peer, 'sdt')[0]! },
  { op: 'joinParagraphs', firstId: paragraph(peer, 'S1'), secondId: paragraph(peer, 'S2') },
];

function expectAll(harness: ReturnType<typeof harnessWith>, peers: Peer[], expected: unknown) {
  for (const peer of peers.slice(1)) harness.expectConverged(peers[0]!, peer);
  for (const peer of peers) expect(view(peer)).toEqual(expected);
}

function expectReopens(peer: Peer, expected: unknown) {
  const pkg = peer.store.currentPackage();
  const reopened = loadPackage(writeOoxmlPackage(pkg));
  const body = reopened.parts.get(reopened.mainDocumentPart)!.root;
  expect(shape(body)).toEqual(expected);
  expect(saveReopenDigest(reopened)).toEqual(saveReopenDigest(pkg));
}

for (const { label, ids } of ORDERS) {
  describe(`a control removed while a peer adds inside it (${label})`, () => {
    test('keeps the added paragraph where the control was, through undo and redo', async () => {
      const harness = harnessWith(ids);
      const { alice, bob, pause, resume } = await harness.pair(DOCUMENT);
      pause();
      addParagraph(harness, alice, 'S1');
      harness.apply(bob, unwrap(bob));
      resume();
      const kept = ['Before', 'S1', 'NEW', 'S2', 'After'];
      expectAll(harness, [alice, bob], kept);
      expectReopens(bob, kept);

      const carol = await harness.join(alice, 'carol');
      expectAll(harness, [alice, bob, carol], kept);

      expect(bob.room.session.undo()).toBe(true);
      expectAll(
        harness,
        [alice, bob, carol],
        ['Before', { control: ['S1', 'NEW', 'S2'] }, 'After']
      );
      expect(bob.room.session.redo()).toBe(true);
      expectAll(harness, [alice, bob, carol], kept);

      // Alice's Enter and typing are one undo step.
      expect(alice.room.session.undo()).toBe(true);
      expectAll(harness, [alice, bob, carol], ['Before', 'S1', 'S2', 'After']);
      expect(alice.room.session.redo()).toBe(true);
      expectAll(harness, [alice, bob, carol], kept);
    });

    test('keeps it when the removal is a range delete of all the control text', async () => {
      const harness = harnessWith(ids);
      const { alice, bob, pause, resume } = await harness.pair(DOCUMENT);
      pause();
      addParagraph(harness, alice, 'S1');
      harness.apply(bob, deleteAllText(bob));
      resume();
      const kept = ['Before', '', 'NEW', 'After'];
      expectAll(harness, [alice, bob], kept);
      expectReopens(alice, kept);

      expect(bob.room.session.undo()).toBe(true);
      expectAll(harness, [alice, bob], ['Before', { control: ['S1', 'NEW', 'S2'] }, 'After']);
      expect(bob.room.session.redo()).toBe(true);
      expectAll(harness, [alice, bob], kept);
    });

    test('keeps blocks added before the first paragraph, in their order', async () => {
      const harness = harnessWith(ids);
      const { alice, bob, pause, resume } = await harness.pair(DOCUMENT);
      pause();
      harness.apply(alice, [
        {
          op: 'insertTable',
          beforeParagraphId: paragraph(alice, 'S1'),
          rows: 1,
          cols: 1,
          columnWidthTwips: 2000,
        },
      ]);
      harness.apply(bob, unwrap(bob));
      resume();
      const kept = ['Before', '[T]', 'S1', 'S2', 'After'];
      expectAll(harness, [alice, bob], kept);
      expectReopens(bob, kept);
    });

    test('keeps it for a peer that was offline, and after a reload from the room', async () => {
      const harness = harnessWith(ids);
      const { alice, bob, pause, resume } = await harness.pair(DOCUMENT);
      pause();
      harness.apply(bob, unwrap(bob));
      addParagraph(harness, alice, 'S2');
      resume();
      const kept = ['Before', 'S1', 'S2', 'NEW', 'After'];
      expectAll(harness, [alice, bob], kept);
      const reloaded = await harness.remount(bob);
      expect(view(reloaded)).toEqual(kept);
      harness.expectConverged(alice, reloaded);
    });

    test('a control deleted with its content takes the added paragraph with it', async () => {
      const harness = harnessWith(ids);
      const { alice, bob, pause, resume } = await harness.pair(DOCUMENT);
      pause();
      addParagraph(harness, alice, 'S1');
      harness.apply(bob, [
        { op: 'removeContentControl', controlId: idsOf(bob, 'sdt')[0]!, keepContent: false },
      ]);
      resume();
      expectAll(harness, [alice, bob], ['Before', 'After']);
    });
  });
}
