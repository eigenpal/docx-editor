// A tab (`w:tab`, CT_Empty, ECMA-376 Part 1, 17.3.3.32) after content whose next stop is a
// custom left stop (`w:tab` in `w:tabs`, CT_TabStop, 17.3.1.37) past the margin.
//
// From compatibility mode 15 on (`w:compatSetting`, 17.15.3.4), the tab opens the next line,
// with or without text after it. A stop up to the margin takes the tab on its line. Before
// mode 15 the tab stays on its line. The standard states where a tab advances to, not what
// happens when that place is past the line.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';
import { tabOpensLineEdge } from '../paragraph-tab-flow.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const tab = '<w:r><w:tab/></w:r>';
const stops = (...positions: (number | [string, number])[]) =>
  `<w:tabs>${positions
    .map((stop) => (typeof stop === 'number' ? (['left', stop] as const) : stop))
    .map(([alignment, position]) => `<w:tab w:val="${alignment}" w:pos="${position}"/>`)
    .join('')}</w:tabs>`;

function layOut(body: string, mode: number | undefined) {
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return layoutSemanticDocument(read.part, 1, {
    measurer: createFixedMeasurer(6, 12),
    styleCascade: elevenPointDefaults(),
    compatibilityMode: mode,
    geometry: { width: 400, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
}

/**
 * The text of each line of one paragraph in a text column 400pt (8000 twips) wide. A `mode`
 * of null is a document that declares no compatibility mode.
 */
function lines(content: string, pPr: string, mode: number | null = 15): string[] {
  const body = `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`;
  return linesOf(layOut(body, mode ?? undefined)).map((line) =>
    line.spans.map((span) => span.text).join('')
  );
}

describe('a tab whose next stop is a custom left stop past the margin, from mode 15 on', () => {
  test('opens the next line, with nothing after it', () => {
    expect(lines(run('Text') + tab, stops(9000))).toEqual(['Text', '\t']);
  });

  test('starts at the line origin and takes room on the next line', () => {
    const wrapped = layOut(`<w:p><w:pPr>${stops(9000)}</w:pPr>${run('Text') + tab}</w:p>`, 15);
    const placed = linesOf(wrapped)[1]!.spans.find((span) => span.text === '\t')!;
    expect(placed.box.x).toBe(0);
    expect(placed.box.width).toBeGreaterThan(0);
  });

  test('leaves the text before it alone on the first line when text follows', () => {
    expect(lines(run('Text') + tab + run('12'), stops(9000))[0]).toBe('Text');
  });

  test('a stop at the margin keeps the tab, and a stop 1 twip past it does not', () => {
    expect(lines(run('Text') + tab, stops(8000))).toEqual(['Text\t']);
    expect(lines(run('Text') + tab, stops(8001))).toEqual(['Text', '\t']);
    expect(lines(run('Text') + tab, stops(4000))).toEqual(['Text\t']);
  });

  test('each of several tabs opens its own line', () => {
    expect(lines(run('Text') + tab + tab + tab, stops(9000))).toEqual(['Text', '\t', '\t', '\t']);
    // The first tab reaches a stop on the line; the second one has only the stop past the margin.
    expect(lines(run('Text') + tab + tab, stops(4000, 9000))).toEqual(['Text\t', '\t']);
  });

  test('a space counts as content before the tab, and a tab alone stays', () => {
    expect(lines(run(' ') + tab, stops(9000))).toEqual([' ', '\t']);
    expect(lines(tab, stops(9000))).toEqual(['\t']);
  });

  test('a center, right, decimal, or bar stop past the margin keeps the tab', () => {
    for (const alignment of ['center', 'right', 'decimal', 'bar'])
      expect(lines(run('Text') + tab, stops([alignment, 9000]))).toEqual(['Text\t']);
  });

  test('a left tab moves with a word that fits at an earlier stop on the next line', () => {
    const props = stops(2000, 3000, 7600) + '<w:ind w:right="1000"/>';
    const prefix = 'A'.repeat(30);
    expect(lines(run(prefix) + tab + run('Long'), props)).toEqual([prefix, '\tLong']);
    expect(lines(run(prefix) + tab + run('Fit'), props)).toEqual([prefix + '\tFit']);
    expect(lines(run(prefix) + tab + run('Long'), props, 14)).toEqual([prefix + '\tLong']);
  });

  test('two left tabs wrap together if only one stop fits past the indent', () => {
    const props = (last: number) => stops(2000, 3000, 7600, last) + '<w:ind w:right="1000"/>';
    const prefix = 'A'.repeat(30);
    for (const pair of [tab + tab, '<w:r><w:tab/><w:tab/></w:r>']) {
      const content = run(prefix) + pair + run('A');
      expect(lines(content, props(8500))).toEqual([prefix, '\t\tA']);
      expect(lines(content, props(7800))).toEqual([prefix + '\t\tA']);
      expect(lines(content, props(8500), 14)).toEqual([prefix + '\t\tA']);
    }
  });

  test('a stop between a positive right indent and the margin keeps the tab', () => {
    const indent = '<w:ind w:right="1000"/>';
    expect(lines(run('Text') + tab, stops(7600) + indent)).toEqual(['Text\t']);
    expect(lines(run('Text') + tab, stops(8000) + indent)).toEqual(['Text\t']);
    expect(lines(run('Text') + tab, stops(9000) + indent)).toEqual(['Text', '\t']);
  });

  test('a negative right indent moves the edge to the end of the line', () => {
    const indent = '<w:ind w:right="-1000"/>';
    expect(lines(run('Text') + tab, stops(8800) + indent)).toEqual(['Text\t']);
    expect(lines(run('Text') + tab, stops(9000) + indent)).toEqual(['Text\t']);
    expect(lines(run('Text') + tab, stops(9200) + indent)).toEqual(['Text', '\t']);
  });

  test('the line that the tab closes is aligned as a line that wraps', () => {
    // A justified line spreads to the margin; the last line, with the tab, does not.
    const wordStarts = (alignment: string) => {
      const paragraph =
        `<w:p><w:pPr>${stops(9000)}<w:jc w:val="${alignment}"/></w:pPr>` +
        `${run('Aa bb cc') + tab}</w:p>`;
      const [first, second] = linesOf(layOut(paragraph, 15));
      expect(second!.spans.map((span) => span.text).join('')).toBe('\t');
      return first!.spans
        .filter((span) => span.text.trim() !== '')
        .map((span) => Math.round(first!.box.x + span.box.x));
    };
    expect(wordStarts('left')).toEqual([0, 18, 36]);
    expect(wordStarts('both')).toEqual([0, 194, 388]);
    expect(wordStarts('center')).toEqual([176, 194, 212]);
    expect(wordStarts('right')).toEqual([352, 370, 388]);
  });

  test('after text at an aligned stop past the right indent, the tab reaches its first stop on the next line', () => {
    // The right stop at 385pt lies between the right indent (370pt) and the margin (400pt).
    const pPr = stops(['right', 7700], 8200) + '<w:ind w:right="600"/>';
    const spans = (content: string) =>
      linesOf(layOut(`<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`, 15)).map((line) =>
        line.spans.map((span) => [span.text, Math.round(span.box.x), Math.round(span.box.width)])
      );
    const first = [
      ['Text', 0, 24],
      ['\t', 24, 349],
      ['ab', 373, 12],
    ];
    // Without text after it, the tab takes the next line alone.
    expect(spans(run('Text') + tab + run('ab') + tab)).toEqual([first, [['\t', 0, 385]]]);
    // With text after it, that text ends at the right stop of the next line.
    expect(spans(run('Text') + tab + run('ab') + tab + run('zz'))).toEqual([
      first,
      [
        ['\t', 0, 373],
        ['zz', 373, 12],
      ],
    ]);
  });

  test('the edge is the margin, or the right indent past it or without a margin extent', () => {
    const margin = { left: 0, right: 400 };
    const modern = { customStopPastMarginOpensLine: true, marginExtent: margin };
    expect(tabOpensLineEdge(modern, 350, false)).toBe(400);
    expect(tabOpensLineEdge(modern, 450, false)).toBe(450);
    expect(tabOpensLineEdge({ customStopPastMarginOpensLine: true }, 350, false)).toBe(350);
  });

  test('a full line closes at the tab as before, and the tab has no width on the next line', () => {
    // The centered text ends at the margin, so the line is full when the second tab comes.
    const pPr = stops(['center', 7700], 8200) + '<w:ind w:right="600"/>';
    const content = run('Text') + tab + run('abcdefgh') + tab + run('zz');
    const second = linesOf(layOut(`<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`, 15))[1]!;
    expect(
      second.spans.map((span) => [span.text, Math.round(span.box.x), Math.round(span.box.width)])
    ).toEqual([
      ['\t', 0, 0],
      ['zz', 0, 12],
    ]);
  });

  test('the paragraph alignment does not change the rule', () => {
    for (const alignment of ['both', 'center', 'right'])
      expect(lines(run('Text') + tab, stops(9000) + `<w:jc w:val="${alignment}"/>`)).toHaveLength(
        2
      );
  });
});

describe('where the rule does not hold', () => {
  test('before mode 15 the tab stays on its line', () => {
    for (const mode of [null, 11, 12, 14]) {
      expect(lines(run('Text') + tab, stops(9000), mode)).toEqual(['Text\t']);
      expect(lines(run('Text') + tab + tab + tab, stops(9000), mode)).toHaveLength(1);
    }
  });

  function cellLines(mode: number, props: string, content: string) {
    const paragraph = `<w:p><w:pPr>${props}</w:pPr>${content}</w:p>`;
    const table =
      '<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr>' +
      `<w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${paragraph}</w:tc></w:tr></w:tbl><w:p/>`;
    return linesOf(layOut(table, mode))
      .map((line) => line.spans.map((span) => span.text).join(''))
      .filter((text) => text !== '');
  }

  test('a custom stop inside the cell margin keeps the tab past the right indent', () => {
    const props = stops(3640) + '<w:ind w:right="400"/>';
    const text = run('Text') + tab + run(' Next');
    expect(cellLines(15, props, text)).toEqual(['Text\t ', 'Next']);
    expect(cellLines(14, props, text)).toEqual(['Text', '\t Next']);
    expect(cellLines(15, stops(3640), text)).toEqual(['Text\t ', 'Next']);
  });

  test('in a table cell a stop past the cell edge opens the next line from mode 15 on', () => {
    const cell = (mode: number) => cellLines(mode, stops(9000), run('Text') + tab);
    expect(cell(15)).toEqual(['Text', '\t']);
    expect(cell(14)).toEqual(['Text\t']);
  });

  test('a right-to-left paragraph keeps its own tab rule', () => {
    expect(lines(run('Text') + tab, stops(9000) + '<w:bidi/>')).toEqual(
      lines(run('Text') + tab, stops(9000) + '<w:bidi/>', 14)
    );
  });

  test('a line beside a frame keeps its own tab rule', () => {
    // The frame takes the right side of the text column, so the lines beside it end sooner.
    const frame =
      '<w:p><w:pPr><w:framePr w:w="2400" w:h="1440" w:hRule="exact" w:hSpace="180" ' +
      'w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:xAlign="right" w:y="1"/></w:pPr>' +
      `${run('Frame')}</w:p>`;
    const beside = (mode: number) =>
      linesOf(layOut(`${frame}<w:p><w:pPr>${stops(9000)}</w:pPr>${run('Text') + tab}</w:p>`, mode))
        .map((line) => line.spans.map((span) => span.text).join(''))
        .filter((text) => text.startsWith('Text') || text === '\t');
    expect(beside(15)).toEqual(beside(14));
    expect(beside(15)).toEqual(['Text\t']);
  });

  test('the edge is unset in a legacy mode and beside a wrapped object; a cell takes its text edge', () => {
    const margin = { left: 0, right: 400 };
    const modern = { customStopPastMarginOpensLine: true, marginExtent: margin };
    expect(tabOpensLineEdge(modern, 350, true)).toBeUndefined();
    expect(tabOpensLineEdge({ marginExtent: margin }, 350, false)).toBeUndefined();
    expect(tabOpensLineEdge(undefined, 350, false)).toBeUndefined();
    const inCell = { ...modern, cellAnchorScope: { inTableCell: true } } as Parameters<
      typeof tabOpensLineEdge
    >[0];
    expect(tabOpensLineEdge(inCell, 350, false)).toBe(400);
  });
});
