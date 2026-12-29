// A word too wide for the line breaks after the tab that opens the line (`w:tab`, Tab Character,
// `CT_Empty`, ECMA-376 Part 1, 17.3.3.32). A floating table (`w:tblpPr`, `CT_TblPPr`, 17.4.57) or
// a shape with square wrapping (`wp:wrapSquare`, `CT_WrapSquare`, 20.4.2.17) moves the tab and the
// word only where it narrows that line, and the rest of the word only where it narrows its line.
// At a center or right stop (`w:tab`, `CT_TabStop`, 17.3.1.37; `ST_TabJc`, 17.18.84), the tab
// takes no width before such a word.

import { describe, expect, test } from 'bun:test';
import { WML_NAMESPACE_URI } from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type LineRecord } from '../semantic-records.ts';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const EMU = 12_700;

const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const paragraph = (content: string, pPr = '') => `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`;
const tab = '<w:r><w:tab/></w:r>';
const lead = (count: number) => paragraph(run('Lead')).repeat(count);
/** 270pt wide: wider than the 240pt line and than the 204pt after a tab to 36pt. */
const word = 'L'.repeat(45);

interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A square-wrapped object at a place on the page, in points. */
const shape = ({ x, y, width, height }: Box) =>
  '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" ' +
  'behindDoc="0" locked="0" allowOverlap="1" layoutInCell="1" relativeHeight="1">' +
  '<wp:simplePos x="0" y="0"/>' +
  `<wp:positionH relativeFrom="page"><wp:posOffset>${x * EMU}</wp:posOffset></wp:positionH>` +
  `<wp:positionV relativeFrom="page"><wp:posOffset>${y * EMU}</wp:posOffset></wp:positionV>` +
  `<wp:extent cx="${width * EMU}" cy="${height * EMU}"/><wp:wrapSquare wrapText="bothSides"/>` +
  `<wp:docPr id="1" name="shape"/><a:graphic><a:graphicData uri="${PIC}"><pic:pic>` +
  '<pic:nvPicPr><pic:cNvPr id="1" name=""/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
  `<pic:spPr><a:xfrm><a:ext cx="${width * EMU}" cy="${height * EMU}"/></a:xfrm>` +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor>' +
  '</w:drawing></w:r>';
const farShape = shape({ x: 0, y: 300, width: 40, height: 40 });

/** A floating table 40pt tall at the left page edge. */
const table = (y: number, width: number) =>
  '<w:tbl><w:tblPr><w:tblpPr w:vertAnchor="page" w:horzAnchor="page" w:tblpX="1" ' +
  `w:tblpY="${y * 20 + 1}"/><w:tblW w:w="${width * 20}" w:type="dxa"/>` +
  '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="0" w:type="dxa"/>' +
  '<w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
  `<w:tblGrid><w:gridCol w:w="${width * 20}"/></w:tblGrid>` +
  '<w:tr><w:trPr><w:trHeight w:val="800" w:hRule="exact"/></w:trPr>' +
  `<w:tc><w:tcPr><w:tcW w:w="${width * 20}" w:type="dxa"/></w:tcPr>${paragraph(run('Cell'))}` +
  '</w:tc></w:tr></w:tbl>';

/** The lines of the paragraph that holds the long word: 240pt wide, 6pt per character. */
function wordLines(body: string): LineRecord[] {
  const part = load(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:wp="${WP}" xmlns:a="${A}" ` +
      `xmlns:pic="${PIC}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
  );
  const lines = linesOf(
    layoutSemanticDocument(part, 1, {
      measurer: createFixedMeasurer(6, 12),
      styleCascade: elevenPointDefaults(),
      inlineDrawingLayout: layoutContext(part),
      geometry: { width: 240, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    })
  );
  const holder = lines.find((line) => line.spans.some((span) => span.text.includes('LL')))!;
  return lines.filter((line) => line.range.paragraphId === holder.range.paragraphId);
}

const texts = (lines: readonly LineRecord[]) =>
  lines.map((line) => line.spans.map((span) => span.text).join(''));
const ranges = (lines: readonly LineRecord[]) =>
  lines.map((line) => [line.range.start, line.range.end]);
/** The first long-word span of a line. */
const wordSpan = (line: LineRecord) => line.spans.find((span) => span.text.startsWith('L'))!;

describe('a float that does not touch the lines leaves the word at its leading tab', () => {
  const answer = paragraph(tab + run(word));
  const cases: readonly (readonly [string, string])[] = [
    ['no float', lead(5) + answer],
    ['a full-width table above', table(0, 240) + lead(5) + answer],
    ['a narrow table above', table(0, 80) + lead(5) + answer],
    ['a table below', table(300, 240) + lead(5) + answer],
    ['a shape above', paragraph(shape({ x: 0, y: 0, width: 40, height: 40 })) + lead(5) + answer],
    ['a shape below', paragraph(farShape + run('Lead')) + answer],
    [
      'a word split across runs',
      table(0, 240) + lead(5) + paragraph(tab + run(word.slice(0, 20)) + run(word.slice(20))),
    ],
  ];
  for (const [name, body] of cases) {
    test(name, () => {
      const lines = wordLines(body);
      // The tab reaches 36pt, which leaves room for 34 characters of 6pt.
      expect(texts(lines)).toEqual([`\t${'L'.repeat(34)}`, 'L'.repeat(11)]);
      expect(ranges(lines)).toEqual([
        [0, 35],
        [35, 46],
      ]);
      expect(wordSpan(lines[0]!).box.x).toBeCloseTo(36, 5);
      expect(wordSpan(lines[1]!).box.x).toBeCloseTo(0, 5);
      expect(lines[1]!.box.y - lines[0]!.box.y).toBeCloseTo(12, 5);
    });
  }
});

test('a tab after an anchor in the same paragraph keeps the word on its line', () => {
  // The anchor takes one offset and no room, so each later offset moves by one.
  const lines = wordLines(lead(1) + paragraph(farShape + tab + run(word)));

  expect(texts(lines)).toEqual([`\t${'L'.repeat(34)}`, 'L'.repeat(11)]);
  expect(ranges(lines)).toEqual([
    [0, 36],
    [36, 47],
  ]);
  expect(wordSpan(lines[0]!).box.x).toBeCloseTo(36, 5);
});

test('the last of two leading tabs still moves down with the word', () => {
  for (const before of ['', table(0, 240)]) {
    const lines = wordLines(before + lead(5) + paragraph(tab + tab + run(word)));

    expect(texts(lines)).toEqual(['\t', `\t${'L'.repeat(34)}`, 'L'.repeat(11)]);
    expect(ranges(lines)).toEqual([
      [0, 1],
      [1, 36],
      [36, 47],
    ]);
    expect(wordSpan(lines[1]!).box.x).toBeCloseTo(36, 5);
  }
});

/** The answer paragraph starts at 12pt, below the paragraph that holds the shape. */
const besideShape = (box: Box, content: string, pPr = '') =>
  wordLines(paragraph(shape(box) + run('Lead')) + paragraph(content, pPr));
const tops = (lines: readonly LineRecord[]) => lines.map((line) => Math.round(line.box.y));
const wordX = (lines: readonly LineRecord[]) =>
  lines.map((line) => Math.round(wordSpan(line).box.x));
const broken = [`\t${'L'.repeat(34)}`, 'L'.repeat(11)];

describe('a float that narrows only the line after the tab', () => {
  // The line of the tab covers 12pt to 24pt. The next line covers 24pt to 36pt.
  const cases = [
    ['on the left', { x: 0, y: 26, width: 60, height: 4 }, 60, 24],
    ['on the right', { x: 100, y: 26, width: 140, height: 4 }, 0, 24],
    ['on the full width', { x: 0, y: 26, width: 240, height: 40 }, 0, 66],
  ] as const;
  for (const [name, box, x, y] of cases) {
    test(`${name}, moves only the rest of the word`, () => {
      const lines = besideShape(box, tab + run(word));

      expect(texts(lines)).toEqual(broken);
      expect(ranges(lines)).toEqual([
        [0, 35],
        [35, 46],
      ]);
      expect(wordX(lines)).toEqual([36, x]);
      expect(tops(lines)).toEqual([12, y]);
    });
  }

  test('as an anchor of the same paragraph', () => {
    const own = shape({ x: 0, y: 26, width: 60, height: 4 });
    const lines = wordLines(lead(1) + paragraph(own + tab + run(word)));

    expect(texts(lines)).toEqual(broken);
    expect(wordX(lines)).toEqual([36, 60]);
    expect(tops(lines)).toEqual([12, 24]);
  });

  test('sends the rest of the word to the passage that holds it whole', () => {
    // The rest is 96pt wide: wider than the 80pt to the left of the shape.
    const middle = { x: 80, y: 26, width: 40, height: 4 };
    for (const cut of [50, 44, 20]) {
      const long = 'L'.repeat(50);
      const content = run(long.slice(0, cut)) + (cut < 50 ? run(long.slice(cut)) : '');
      const lines = besideShape(middle, tab + content);

      expect(texts(lines)).toEqual([`\t${'L'.repeat(34)}`, 'L'.repeat(16)]);
      expect(wordX(lines)).toEqual([36, 120]);
      expect(tops(lines)).toEqual([12, 24]);
    }
  });
});

describe('a float that narrows the line of the tab', () => {
  const right = { x: 180, y: 14, width: 60, height: 4 };

  test('moves the tab below it with a word that has to break', () => {
    const lines = besideShape(right, tab + run(word));

    expect(texts(lines)).toEqual(broken);
    expect(wordX(lines)).toEqual([36, 0]);
    expect(tops(lines)).toEqual([18, 30]);
  });

  test('moves the tab below it with a word that fits only there', () => {
    const lines = besideShape(right, tab + run('L'.repeat(30)));

    expect(texts(lines)).toEqual([`\t${'L'.repeat(30)}`]);
    expect(wordX(lines)).toEqual([36]);
    expect(tops(lines)).toEqual([18]);
  });

  test('keeps the tab with a word that fits beside it', () => {
    const lines = besideShape(right, tab + run('L'.repeat(20)));

    expect(texts(lines)).toEqual([`\t${'L'.repeat(20)}`]);
    expect(wordX(lines)).toEqual([36]);
    expect(tops(lines)).toEqual([12]);
  });

  test('keeps the first of two tabs and moves the last one down with the word', () => {
    const lines = besideShape(right, tab + tab + run(word));

    expect(texts(lines)).toEqual(['\t', ...broken]);
    expect(wordX(lines.slice(1))).toEqual([36, 0]);
    expect(tops(lines)).toEqual([12, 24, 36]);
  });
});

describe('text before the tab stays on its line', () => {
  const moved = ['Text', ...broken];

  test('with a float elsewhere on the page or in the paragraph', () => {
    const content = run('Text') + tab + run(word);
    const bodies = [
      lead(1) + paragraph(content),
      table(300, 240) + lead(1) + paragraph(content),
      paragraph(farShape + run('Lead')) + paragraph(content),
      lead(1) + paragraph(farShape + content),
      lead(1) + paragraph(content + farShape),
    ];
    for (const body of bodies) {
      const lines = wordLines(body);
      expect(texts(lines)).toEqual(moved);
      expect(wordX(lines.slice(1))).toEqual([36, 0]);
      expect(tops(lines)).toEqual([12, 24, 36]);
    }
  });

  test('and the tab clears a float that narrows the next line', () => {
    for (const box of [
      { x: 180, y: 26, width: 60, height: 8 },
      { x: 0, y: 26, width: 240, height: 8 },
    ]) {
      const lines = besideShape(box, run('Text') + tab + run(word));

      expect(texts(lines)).toEqual(moved);
      expect(wordX(lines.slice(1))).toEqual([36, 0]);
      expect(tops(lines)).toEqual([12, 34, 46]);
    }
  });
});

for (const alignment of ['center', 'right'] as const) {
  // The stop is at 200pt.
  const stops = `<w:tabs><w:tab w:val="${alignment}" w:pos="4000"/></w:tabs>`;
  const content = tab + run(word);

  describe(`a ${alignment} stop`, () => {
    test('takes no width before a word wider than the line', () => {
      const bodies = [
        lead(1) + paragraph(content, stops),
        paragraph(farShape + run('Lead')) + paragraph(content, stops),
      ];
      for (const body of bodies) {
        const lines = wordLines(body);
        expect(texts(lines)).toEqual([`\t${'L'.repeat(40)}`, 'L'.repeat(5)]);
        expect(ranges(lines)).toEqual([
          [0, 41],
          [41, 46],
        ]);
        expect(wordX(lines)).toEqual([0, 0]);
        expect(tops(lines)).toEqual([12, 24]);
      }
    });

    test('keeps the wide word on its line when a float narrows only the next line', () => {
      const lines = besideShape({ x: 0, y: 26, width: 60, height: 4 }, content, stops);

      expect(texts(lines)).toEqual([`\t${'L'.repeat(40)}`, 'L'.repeat(5)]);
      expect(wordX(lines)).toEqual([0, 60]);
      expect(tops(lines)).toEqual([12, 24]);
    });

    test('moves below a float that narrows its line, with a wide word', () => {
      const lines = besideShape({ x: 180, y: 14, width: 60, height: 4 }, content, stops);

      expect(texts(lines)).toEqual([`\t${'L'.repeat(40)}`, 'L'.repeat(5)]);
      expect(wordX(lines)).toEqual([0, 0]);
      expect(tops(lines)).toEqual([18, 30]);
    });

    test('still aligns a word that fits the line', () => {
      const short = tab + run('L'.repeat(10));
      const x = alignment === 'center' ? 170 : 140;
      for (const lines of [
        wordLines(lead(1) + paragraph(short, stops)),
        besideShape({ x: 0, y: 300, width: 40, height: 40 }, short, stops),
      ]) {
        expect(texts(lines)).toEqual([`\t${'L'.repeat(10)}`]);
        expect(wordX(lines)).toEqual([x]);
        expect(tops(lines)).toEqual([12]);
      }
    });

    test('keeps its line after visible text', () => {
      const labeled = paragraph(run('Text') + content, stops);
      for (const before of [lead(1), paragraph(farShape + run('Lead'))]) {
        const lines = wordLines(before + labeled);
        expect(texts(lines)).toEqual(['Text\t', 'L'.repeat(40), 'L'.repeat(5)]);
        expect(wordX(lines.slice(1))).toEqual([0, 0]);
      }
    });
  });
}
