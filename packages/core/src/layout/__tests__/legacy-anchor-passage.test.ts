import { expect, test } from 'bun:test';
import {
  createFixedMeasurer,
  layoutSemanticDocument,
  createLayoutSession,
} from '../semantic-layout.ts';
import { anchorPairInParagraph, load, layoutContext } from './anchored-drawing-test-fixtures.ts';
import { loadFixture } from './punctuation-kerning-fixture.ts';

function positions(sameParagraph: boolean, side: string, mode = 12) {
  let xml = anchorPairInParagraph({
    first: { x: 30, y: 0 },
    second: { x: 10, y: 0 },
    width: 60,
    height: 70,
    allowOverlap: '1',
    text: '',
  })
    .replace('wrapText="bothSides"', `wrapText="${side}"`)
    .replace(
      /<wp:wrapSquare wrapText="bothSides"[^>]*\/>\s*<wp:docPr id="2"/,
      '<wp:wrapNone/><wp:docPr id="2"'
    );
  if (!sameParagraph)
    xml = xml.replace('</w:r><w:r><w:drawing>', '</w:r></w:p><w:p><w:r><w:drawing>');
  const part = load(xml);
  const options = {
    compatibilityMode: mode,
    measurer: createFixedMeasurer(6, 14),
    inlineDrawingLayout: layoutContext(part),
    session: createLayoutSession(),
  };
  const render = (rev: number) =>
    layoutSemanticDocument(part, rev, options).pages[0]!.anchoredDrawings!.map((d) => d.x);
  const first = render(1);
  expect(render(2)).toEqual(first);
  return first;
}
test('column offsets in an empty legacy line start beside the largest-side square', () => {
  expect(positions(false, 'largest')).toEqual([30, 100]);
  expect(positions(true, 'largest')).toEqual([30, 100]);
  expect(positions(false, 'bothSides')).toEqual([30, 10]);
  expect(positions(false, 'largest', 15)).toEqual([30, 10]);
});

test('a legacy cell fits a Latin word and its punctuation inside the cell', () => {
  const fixture = {
    compatibility: 12 as const,
    available: 240,
    paragraphProperties: '<w:jc w:val="left"/>',
    runProperties: '<w:lang w:val="fr-FR" w:eastAsia="zh-CN"/>',
    text: 'Alpha Beta.',
  };
  const wrapParagraph = (p: string) =>
    '<w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="4800"/><w:tblCellMar><w:left w:type="dxa" w:w="0"/><w:right w:type="dxa" w:w="0"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid><w:tr><w:tc>' +
    p +
    '</w:tc></w:tr></w:tbl>';
  const lines = (cell: boolean, runProperties = fixture.runProperties) =>
    loadFixture({ ...fixture, runProperties, ...(cell ? { wrapParagraph } : {}) })
      .lines.map((l) => l.spans.map((s) => s.text).join(''))
      .filter(Boolean);
  expect(lines(false)).toEqual(['Alpha Beta.']);
  expect(lines(true)).toEqual(['Alpha ', 'Beta.']);
  expect(lines(true, '<w:lang w:eastAsia="zh-CN"/>')).toEqual(['Alpha Beta.']);
  expect(lines(true, '<w:lang w:val="zh-CN" w:eastAsia="zh-CN"/>')).toEqual(['Alpha Beta.']);
});
