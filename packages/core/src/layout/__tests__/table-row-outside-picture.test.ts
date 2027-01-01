import { describe, expect, test } from 'bun:test';
import { load, layoutContext } from './anchored-drawing-test-fixtures.ts';
import { markAnchoredDrawings, republishAnchoredDrawings } from '../anchored-drawing-collect.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { AnchoredDrawingRecord } from '../drawing-layout.ts';
import type { BlockFragmentRecord, LineRecord } from '../semantic-records.ts';

// A picture with `wp:anchor/@layoutInCell="0"` (CT_Anchor, ECMA-376 Part 1 §20.4.2.3) is placed
// against the page, not its cell. Inside a nested table it moves the later text of its own outer
// row down, so that row can need more height than it measured before the picture had a place.

const NAMESPACES =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const PICTURE_URI = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const PAGE_HEIGHT_PT = 300;
const PICTURE_HEIGHT_PT = 60;

const size = `cx="${40 * 12_700}" cy="${PICTURE_HEIGHT_PT * 12_700}"`;
/** A picture `down` points below its paragraph. */
const picture = (down: number) =>
  '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" behindDoc="0" ' +
  'locked="0" allowOverlap="1" layoutInCell="0" relativeHeight="1"><wp:simplePos x="0" y="0"/>' +
  '<wp:positionH relativeFrom="column"><wp:posOffset>0</wp:posOffset></wp:positionH>' +
  '<wp:positionV relativeFrom="paragraph">' +
  `<wp:posOffset>${down * 12_700}</wp:posOffset></wp:positionV>` +
  `<wp:extent ${size}/><wp:wrapTopAndBottom/><wp:docPr id="1" name="picture"/>` +
  `<a:graphic><a:graphicData uri="${PICTURE_URI}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/>` +
  '<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/>' +
  `</a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:ext ${size}/></a:xfrm>` +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor>' +
  '</w:drawing></w:r>';

const paragraph = (content: string) => `<w:p>${content}</w:p>`;
const line = (word: string) => paragraph(`<w:r><w:t>${word}</w:t></w:r>`);
const lines = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => line(`${prefix}${index}`)).join('');
const row = (content: string, properties = '') =>
  `<w:tr>${properties && `<w:trPr>${properties}</w:trPr>`}<w:tc>${content}</w:tc></w:tr>`;
const table = (rows: string) =>
  `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`;

/** An outer row: a nested table with the picture after row `a8`, then one more line. */
const pictureRow = (down: number, after: number, properties = '') =>
  row(
    table(rowsOf('a', 9) + row(paragraph(picture(down))) + rowsOf('b', after)) + line('c0'),
    properties
  );
const rowsOf = (prefix: string, count: number) =>
  named(prefix, count)
    .map((word) => row(line(word)))
    .join('');
const pictureRowWords = (after: number) => [...named('a', 9), ...named('b', after), 'c0'];

function layout(body: string) {
  const part = load(
    `<w:document ${NAMESPACES}><w:body>${body}<w:sectPr>` +
      `<w:pgSz w:w="6000" w:h="${PAGE_HEIGHT_PT * 20}"/>` +
      '<w:pgMar w:top="0" w:bottom="0" w:left="200" w:right="200"/></w:sectPr></w:body></w:document>'
  );
  const { pages } = layoutSemanticDocument(part, 1, {
    measurer: createFixedMeasurer(6, 14),
    inlineDrawingLayout: layoutContext(part),
    compatibilityMode: 14,
  });
  return pages.map((page) => ({
    lines: page.fragments.flatMap(linesOf),
    pictures: page.anchoredDrawings ?? [],
    bottom: Math.max(...page.fragments.map((fragment) => fragment.box.y + fragment.box.height)),
  }));
}

function linesOf(block: BlockFragmentRecord): readonly LineRecord[] {
  if (block.kind === 'paragraph') return block.lines;
  if (block.kind !== 'table') return [];
  return block.rows.flatMap((placed) =>
    placed.cells.flatMap((cell) => (cell.vMergeContinue ? [] : cell.blocks.flatMap(linesOf)))
  );
}

const textOf = (placed: LineRecord) => placed.spans.map((span) => span.text).join('');
const words = (pages: ReturnType<typeof layout>) =>
  pages.map((page) => page.lines.map(textOf).filter((text) => /\w/.test(text)));
const named = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}${index}`);

const pictureCounts = (pages: ReturnType<typeof layout>) =>
  pages.map((page) => page.pictures.length);

/** No page overflows, and no line stands beside the picture that keeps its band free. */
function expectClear(pages: ReturnType<typeof layout>): void {
  for (const page of pages) {
    expect(page.bottom).toBeLessThanOrEqual(PAGE_HEIGHT_PT + 0.001);
    for (const picture of page.pictures)
      for (const placed of page.lines) {
        if (!/\w/.test(textOf(placed))) continue;
        const above = placed.box.y + placed.box.height <= picture.y + 0.001;
        const below = placed.box.y >= picture.y + PICTURE_HEIGHT_PT - 0.001;
        expect(above || below).toBe(true);
      }
  }
}

describe('a table row that its own picture makes taller than the page', () => {
  test('breaks across the pages and keeps every line once', () => {
    const pages = layout(table(pictureRow(130, 10)));
    expect(words(pages)).toEqual([pictureRowWords(10).slice(0, -2), ['b9', 'c0']]);
    expect(pictureCounts(pages)).toEqual([1, 0]);
    expectClear(pages);
  });

  test('moves whole to the next page when it may not split and fits there', () => {
    const pages = layout(lines('p', 3) + table(pictureRow(80, 6, '<w:cantSplit/>')));
    expect(words(pages)).toEqual([named('p', 3), pictureRowWords(6)]);
    expect(pictureCounts(pages)).toEqual([0, 1]);
    expectClear(pages);
  });

  test('breaks as an ordinary row when it is the header row', () => {
    const pages = layout(table(pictureRow(130, 10, '<w:tblHeader/>') + row(line('d0'))));
    expect(words(pages)).toEqual([pictureRowWords(10).slice(0, -2), ['b9', 'c0', 'd0']]);
    expect(pictureCounts(pages)).toEqual([1, 0]);
    expectClear(pages);
  });

  test('does not repeat as a header that fills the next page', () => {
    const header = row(
      table(row(paragraph(picture(100))) + rowsOf('b', 16)) + line('c0'),
      '<w:tblHeader/>'
    );
    const pages = layout(lines('p', 5) + table(header + row(line('d0'))));
    expect(words(pages)).toEqual([[...named('p', 5), ...named('b', 16), 'c0'], ['d0']]);
    expect(pictureCounts(pages)).toEqual([1, 0]);
  });
});

describe('the anchored drawings of a page', () => {
  const drawing = (id: string, paragraphId: string) =>
    ({ drawingNodeId: id, anchorParagraphId: paragraphId }) as AnchoredDrawingRecord;

  test('return to the marked state in the same lists', () => {
    const into = {
      pending: [drawing('1', 'p'), drawing('2', 'q')],
      deferred: [drawing('3', 'q')],
      deferCounts: new Map([['3', 1]]),
    };
    const takeBack = markAnchoredDrawings(into);
    republishAnchoredDrawings(into.pending, 'p', [drawing('1b', 'p')]);
    expect(into.pending.map((one) => one.drawingNodeId)).toEqual(['2', '1b']);
    into.deferred.length = 0;
    into.deferCounts.set('3', 2).set('4', 1);
    takeBack();
    expect(into.pending.map((one) => one.drawingNodeId)).toEqual(['1', '2']);
    expect(into.deferred.map((one) => one.drawingNodeId)).toEqual(['3']);
    expect([...into.deferCounts]).toEqual([['3', 1]]);
  });
});
