/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A vertical merge (`w:vMerge`, `CT_VMerge`, ECMA-376 Part 1 §17.4.84) in a table inside a cell
// (`w:tc`, `CT_Tc`, §17.4.65) continues its text on the next page beside the next row. The break
// changes local layout only, so live replicas must place the same text on each page after
// concurrent edits, undo, redo, a deletion during a remote edit, and a cold join.
import { afterEach, expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart, type OoxmlNode } from '@docx-editor.dev/core/store';
import type { BlockFragmentRecord } from '@docx-editor.dev/core/layout';
import { layoutSemanticDocument } from '../../../../core/src/layout/semantic-layout.ts';
import {
  createPeerHarness,
  nodeText,
  walk,
  zipDocument,
  type Peer,
} from './document-peer-support.ts';

const harness = createPeerHarness('nested-merge-page-break', { offlineEditing: true });
afterEach(() => harness.cleanup());

const p = (text: string) =>
  '<w:p><w:pPr><w:spacing w:line="240" w:lineRule="exact" w:before="0" w:after="0"/></w:pPr>' +
  `${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;
const paragraphs = (...texts: string[]) => texts.map(p).join('');
const tc = (body: string, merge = '') => `<w:tc><w:tcPr>${merge}</w:tcPr>${body}</w:tc>`;
const tr = (...cells: string[]) => `<w:tr>${cells.join('')}</w:tr>`;
const table = (columns: number, ...rows: string[]) =>
  '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblCellMar>' +
  ['top', 'left', 'bottom', 'right'].map((side) => `<w:${side} w:w="0" w:type="dxa"/>`).join('') +
  `</w:tblCellMar></w:tblPr><w:tblGrid>${'<w:gridCol w:w="1500"/>'.repeat(columns)}</w:tblGrid>${rows.join('')}</w:tbl>`;
const nested = table(
  2,
  tr(tc(paragraphs('M0', 'M1', 'M2', 'M3', 'M4'), '<w:vMerge w:val="restart"/>'), tc(p('Side0'))),
  tr(tc(p(''), '<w:vMerge/>'), tc(paragraphs('Side1', 'Side2', 'Side3')))
);
// A page of six 12pt lines, and four of them above the table.
const body =
  paragraphs('Lead0', 'Lead1', 'Lead2', 'Lead3') + table(1, tr(tc(nested + p('')))) + p('End');
const geometry = { width: 400, height: 72, margin: { top: 0, bottom: 0, left: 0, right: 0 } };
const measurer = {
  measure: (text: string) => [...text].length * 5,
  lineMetrics: () => ({ height: 12, baseline: 10 }),
};

function paragraph(peer: Peer, text: string): OoxmlNode {
  let result: OoxmlNode | undefined;
  walk(peer.store.bodyStore().part.root, (node) => {
    if (result === undefined && node.kind === 'paragraph' && nodeText(node) === text) result = node;
  });
  if (!result) throw new Error(`Missing synthetic paragraph ${text}`);
  return result;
}

/** The text on each page with its position, for a replica and for its saved copy. */
function placed(peer: Peer): { text: string; y: number }[][] {
  const { part, revision } = peer.store.bodyStore();
  const linesIn = (block: BlockFragmentRecord): { text: string; y: number }[] =>
    block.kind === 'paragraph'
      ? block.lines
          .map((line) => ({ text: line.spans.map((span) => span.text).join(''), y: line.box.y }))
          .filter(({ text }) => text)
      : block.rows.flatMap((row) => row.cells.flatMap((cell) => cell.blocks.flatMap(linesIn)));
  const pagesOf = (source: typeof part) =>
    layoutSemanticDocument(source, revision, { geometry, measurer }).pages.map((page) =>
      page.fragments.flatMap(linesIn)
    );
  const reopened = readOoxmlPart(serializeOoxmlPart(part), {
    name: '/word/document.xml',
    contentType: 'application/xml',
  });
  if (!reopened.ok) throw new Error(reopened.reason);
  const live = pagesOf(part);
  expect(pagesOf(reopened.part)).toEqual(live);
  return live;
}

test('live replicas break a nested merge at the same line', async () => {
  const { alice, bob, pause, resume } = await harness.pair(zipDocument(body));
  /** The merged text on each page, the same for both replicas. */
  const converge = (expected: string[][], other = bob) => {
    harness.expectConverged(alice, other);
    const pages = placed(alice);
    expect(placed(other)).toEqual(pages);
    expect(
      pages.map((page) => page.map(({ text }) => text).filter((text) => text.startsWith('M')))
    ).toEqual(expected);
  };
  converge([
    ['M0', 'M1'],
    ['M2', 'M3', 'M4'],
  ]);

  pause();
  harness.apply(alice, [
    { op: 'insertText', paragraphId: paragraph(alice, 'M1').id, offset: 2, text: 'a' },
  ]);
  harness.apply(bob, [
    { op: 'splitParagraph', paragraphId: paragraph(bob, 'Lead3').id, offset: 2 },
    { op: 'insertText', paragraphId: paragraph(bob, 'M4').id, offset: 2, text: 'b' },
  ]);
  resume();
  const edited = [['M0'], ['M1a', 'M2', 'M3', 'M4b']];
  converge(edited);

  expect(alice.room.session.undo()).toBe(true);
  converge([['M0'], ['M1', 'M2', 'M3', 'M4b']]);
  expect(alice.room.session.redo()).toBe(true);
  converge(edited);

  // Alice deletes a merged paragraph while Bob types into it.
  pause();
  harness.apply(alice, [{ op: 'deleteBlock', blockId: paragraph(alice, 'M0').id }]);
  harness.apply(bob, [
    { op: 'insertText', paragraphId: paragraph(bob, 'M0').id, offset: 2, text: 'c' },
    { op: 'insertText', paragraphId: paragraph(bob, 'M2').id, offset: 2, text: 'd' },
  ]);
  resume();
  const settled = [['M1a'], ['M2d', 'M3', 'M4b']];
  converge(settled);
  converge(settled, await harness.remount(bob));
});
