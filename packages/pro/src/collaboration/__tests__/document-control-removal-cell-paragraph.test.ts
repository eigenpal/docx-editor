/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A block content control that is the only block of a table cell, removed with its content.
// The cell keeps an empty paragraph (CT_Tc, §17.4.65) on every peer, through undo, redo,
// concurrent edits, a rejoin, and save and reopen.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  readOoxmlPackage,
  writeOoxmlPackage,
  type OoxmlNode,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';

const harnesses: ReturnType<typeof createPeerHarness>[] = [];
afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.cleanup();
});

const ORDERS = [
  { label: 'alice has the lower client ID', ids: { alice: 10, bob: 20 } },
  { label: 'alice has the higher client ID', ids: { alice: 20, bob: 10 } },
] as const;

function harnessWith(ids: Readonly<Record<string, number>>) {
  const harness = createPeerHarness('control-removal-cell-paragraph-room', undefined, ids);
  harnesses.push(harness);
  return harness;
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const CONTROL = `<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent>${p('inside')}</w:sdtContent></w:sdt>`;
const DOCUMENT = zipDocument(
  `${p('Before')}<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/>` +
    `</w:tblGrid><w:tr><w:tc>${CONTROL}</w:tc><w:tc>${p('right')}</w:tc></w:tr></w:tbl>` +
    `${p('After')}<w:sectPr/>`
);

/** The first cell as a peer shows it: its blocks, paragraphs by text, controls by content. */
function firstCell(root: OoxmlNode): unknown[] {
  const cell = find(root, (node) => node.kind !== 'textValue' && node.localName === 'tc');
  if (!cell || cell.kind === 'textValue') throw new Error('no cell');
  return cell.children
    .filter((child) => child.kind !== 'textValue' && child.localName !== 'tcPr')
    .map((child) => (child.kind === 'paragraph' ? nodeText(child) : { control: textOf(child) }));
}

function find(node: OoxmlNode, match: (node: OoxmlNode) => boolean): OoxmlNode | null {
  if (match(node)) return node;
  if (node.kind === 'textValue') return null;
  for (const child of node.children) {
    const found = find(child, match);
    if (found) return found;
  }
  return null;
}

function textOf(node: OoxmlNode): string {
  if (node.kind === 'textValue') return node.value;
  return node.children.map(textOf).join('');
}

const view = (peer: Peer) => firstCell(peer.store.bodyStore().part.root);

const controlId = (peer: Peer) =>
  find(peer.store.bodyStore().part.root, (node) => node.kind === 'contentControl')!.id;

const removeControl = (peer: Peer): TreeDocOp => ({
  op: 'removeContentControl',
  controlId: controlId(peer),
  keepContent: false,
});

describe('removing a control that fills a table cell', () => {
  test('leaves one empty paragraph on every peer, through undo, redo, and reopen', async () => {
    const harness = harnessWith(ORDERS[0].ids);
    const { alice, bob } = await harness.pair(DOCUMENT);
    harness.apply(alice, [removeControl(alice)]);
    harness.expectConverged(alice, bob);
    expect(view(alice)).toEqual(['']);
    expect(view(bob)).toEqual(['']);

    expect(alice.room.session.undo()).toBe(true);
    harness.expectConverged(alice, bob);
    expect(view(bob)).toEqual([{ control: 'inside' }]);
    expect(alice.room.session.redo()).toBe(true);
    harness.expectConverged(alice, bob);
    expect(view(bob)).toEqual(['']);

    const reopened = readOoxmlPackage(writeOoxmlPackage(bob.store.currentPackage()));
    if (!reopened.ok) throw new Error(reopened.reason);
    const main = reopened.package.parts.get(reopened.package.mainDocumentPart)!;
    expect(firstCell(main.root)).toEqual(['']);
  });

  test('a peer can type into the paragraph the removal left', async () => {
    const harness = harnessWith(ORDERS[0].ids);
    const { alice, bob } = await harness.pair(DOCUMENT);
    harness.apply(alice, [removeControl(alice)]);
    const cellParagraph = find(
      bob.store.bodyStore().part.root,
      (node) => node.kind === 'paragraph' && nodeText(node) === ''
    )!;
    harness.apply(bob, [{ op: 'insertText', paragraphId: cellParagraph.id, offset: 0, text: 'x' }]);
    harness.expectConverged(alice, bob);
    expect(view(alice)).toEqual(['x']);
  });

  test('a peer that rejoins after the removal sees the empty paragraph', async () => {
    const harness = harnessWith(ORDERS[0].ids);
    const { alice, bob } = await harness.pair(DOCUMENT);
    harness.apply(alice, [removeControl(alice)]);
    const rejoined = await harness.remount(bob);
    expect(view(rejoined)).toEqual(['']);
  });

  for (const { label, ids } of ORDERS) {
    test(`a concurrent edit inside the control converges (${label})`, async () => {
      const harness = harnessWith(ids);
      const { alice, bob, pause, resume } = await harness.pair(DOCUMENT);
      const inside = find(
        bob.store.bodyStore().part.root,
        (node) => node.kind === 'paragraph' && nodeText(node) === 'inside'
      )!;
      pause();
      harness.apply(alice, [removeControl(alice)]);
      harness.apply(bob, [{ op: 'insertText', paragraphId: inside.id, offset: 6, text: '!' }]);
      resume();
      harness.expectConverged(alice, bob);
      const cell = view(alice);
      expect(cell.length).toBeGreaterThan(0);
      expect(JSON.stringify(cell)).not.toContain('inside');
    });

    test(`both peers remove the control at once and the cell keeps a paragraph (${label})`, async () => {
      const harness = harnessWith(ids);
      const { alice, bob, pause, resume } = await harness.pair(DOCUMENT);
      pause();
      harness.apply(alice, [removeControl(alice)]);
      harness.apply(bob, [removeControl(bob)]);
      resume();
      harness.expectConverged(alice, bob);
      const cell = view(alice);
      expect(cell.length).toBeGreaterThan(0);
      expect(cell.every((block) => block === '')).toBe(true);
    });
  }
});
