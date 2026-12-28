/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Two peers that delete the last rows of a table at the same time each keep a table with no
// rows (`w:tbl`, CT_Tbl, ECMA-376 Part 1, 17.4.37, with no `w:tr`, CT_Row, 17.4.78). Two that
// delete the last columns keep rows with no cells (`w:tc`, CT_Tc, 17.4.65). The
// shared state keeps the empty shell, so every peer converges on it; the saved file leaves it
// out, and the file reopens with the paragraphs around it and nothing else.

import { afterEach, describe, expect, test } from 'bun:test';
import {
  readOoxmlPackage,
  serializeOoxmlPart,
  writeOoxmlPackage,
  type OoxmlNode,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { createPeerHarness, nodeText, zipDocument, type Peer } from './document-peer-support.ts';

const harnesses: ReturnType<typeof createPeerHarness>[] = [];
afterEach(() => {
  for (const harness of harnesses.splice(0)) harness.cleanup();
});

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (label: string) =>
  `<w:tr><w:tc>${p(`${label}1`)}</w:tc><w:tc>${p(`${label}2`)}</w:tc></w:tr>`;
const TABLE =
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `${row('A')}${row('B')}</w:tbl>`;
const DOC = zipDocument(p('Before') + TABLE + p('After') + '<w:sectPr/>');

function ids(peer: Peer, harness: ReturnType<typeof createPeerHarness>, localName: string) {
  const found: string[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.localName === localName) found.push(node.id);
    node.children.forEach(visit);
  };
  visit(harness.packageOf(peer).parts.get('/word/document.xml')!.root);
  return found;
}

function savedBody(bytes: Uint8Array): string {
  const reopened = readOoxmlPackage(bytes);
  if (!reopened.ok) throw new Error(reopened.reason);
  const xml = serializeOoxmlPart(reopened.package.parts.get(reopened.package.mainDocumentPart)!);
  return xml.slice(xml.indexOf('<w:body>'));
}

function bodyTexts(bytes: Uint8Array): string[] {
  const reopened = readOoxmlPackage(bytes);
  if (!reopened.ok) throw new Error(reopened.reason);
  const texts: string[] = [];
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'paragraph') texts.push(nodeText(node));
    else node.children.forEach(visit);
  };
  visit(reopened.package.parts.get(reopened.package.mainDocumentPart)!.root);
  return texts;
}

describe('a table that concurrent row deletions leave with no rows', () => {
  for (const order of [
    { alice: 10, bob: 20 },
    { alice: 20, bob: 10 },
  ]) {
    test(`converges, and the saved file leaves it out (alice ${order.alice})`, async () => {
      const harness = createPeerHarness('rowless-table-room', undefined, order);
      harnesses.push(harness);
      const { alice, bob, pause, resume } = await harness.pair(DOC);
      pause();
      const del = (peer: Peer, index: number): TreeDocOp => ({
        op: 'deleteTableRow',
        tableId: ids(peer, harness, 'tbl')[0]!,
        rowId: ids(peer, harness, 'tr')[index]!,
      });
      harness.apply(alice, [del(alice, 0)]);
      harness.apply(bob, [del(bob, 1)]);
      resume();
      harness.expectConverged(alice, bob);
      // The shared state keeps the shell: neither peer removed the table itself.
      expect(ids(alice, harness, 'tbl')).toHaveLength(1);
      expect(ids(alice, harness, 'tr')).toHaveLength(0);
      for (const peer of [alice, bob]) {
        const bytes = writeOoxmlPackage(harness.packageOf(peer));
        expect(savedBody(bytes)).not.toContain('<w:tbl>');
        expect(bodyTexts(bytes)).toEqual(['Before', 'After']);
      }
    });

    test(`the saved file leaves out rows with no cells (alice ${order.alice})`, async () => {
      const harness = createPeerHarness('cellless-table-room', undefined, order);
      harnesses.push(harness);
      const { alice, bob, pause, resume } = await harness.pair(DOC);
      pause();
      const del = (peer: Peer, index: number): TreeDocOp => ({
        op: 'deleteTableColumn',
        tableId: ids(peer, harness, 'tbl')[0]!,
        gridColumnId: ids(peer, harness, 'gridCol')[index]!,
      });
      harness.apply(alice, [del(alice, 0)]);
      harness.apply(bob, [del(bob, 1)]);
      resume();
      harness.expectConverged(alice, bob);
      expect(ids(alice, harness, 'tc')).toHaveLength(0);
      for (const peer of [alice, bob]) {
        const bytes = writeOoxmlPackage(harness.packageOf(peer));
        expect(savedBody(bytes)).not.toContain('<w:tbl>');
        expect(bodyTexts(bytes)).toEqual(['Before', 'After']);
      }
    });
  }
});
