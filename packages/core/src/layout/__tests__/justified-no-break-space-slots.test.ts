// `noBreakSpacesStretch`: on a justified line (`w:jc` `both`, CT_Jc, ECMA-376 Part 1 §17.3.1.13)
// consecutive no-break spaces (U+00A0 in `w:t`, CT_Text, §17.3.3.31) stretch in legacy modes.
// A single no-break space between letters keeps its width in all modes.
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { loadBody } from './float-over-table-harness.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type TextMeasurer } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const URI = 'http://schemas.microsoft.com/office/word';
const measurer: TextMeasurer = {
  measure: (text) => [...text].reduce((sum, c) => sum + (c === ' ' || c === ' ' ? 4 : 10), 0),
  lineMetrics: () => ({ height: 14, baseline: 11 }),
};
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const NBSP = run(' ') + run(' ');

function cascadeOf(mode: number) {
  const read = readOoxmlPart(
    `<w:settings xmlns:w="${W}"><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${URI}" w:val="${mode}"/></w:compat></w:settings>`,
    { name: '/word/settings.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return buildStyleCascadeTable(null, undefined, read.part.root);
}

/** The gap after "bb" and the stretch each space between the words takes, on the first line. */
function firstLine(mode: number, separator: string) {
  const result = layoutSemanticDocument(
    loadBody(
      `<w:p><w:pPr><w:jc w:val="both"/></w:pPr>${run('bb') + separator + run('aa '.repeat(30))}</w:p>` +
        `<w:sectPr><w:pgSz w:w="6000" w:h="6000"/><w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>`
    ),
    1,
    { measurer, compatibilityMode: mode, styleCascade: cascadeOf(mode) }
  );
  const spans = linesOf(result)[0]!.spans;
  const first = spans.findIndex((span) => span.text.startsWith('aa'));
  return {
    gap: spans[first]!.box.x - (spans[0]!.box.x + 20),
    stretch: spans[first + 1]!.box.x - spans[first]!.box.x - 24,
  };
}

test('legacy modes stretch consecutive no-break spaces between words', () => {
  for (const mode of [11, 12, 14]) {
    const line = firstLine(mode, NBSP);
    expect(line.stretch).toBeGreaterThan(0);
    expect(line.gap).toBeCloseTo(8 + 2 * line.stretch, 6);
    expect(line).toEqual(firstLine(mode, run(' ') + run(' ')));
  }
  expect(cascadeOf(14).noBreakSpacesStretch).toBe(true);
});

test('modern modes keep the advance of a no-break space on a justified line', () => {
  const line = firstLine(15, NBSP);
  expect(line.stretch).toBeGreaterThan(0);
  expect(line.gap).toBeCloseTo(8, 6);
  expect(cascadeOf(15).noBreakSpacesStretch).toBeUndefined();
});

test('a no-break space before punctuation stretches equally within and across runs', () => {
  for (const mode of [12, 14, 15]) {
    for (const mark of ['?', '!', ':', ';']) {
      const split = firstLine(mode, run('word\u00a0') + run(mark + ' '));
      const single = firstLine(mode, run('word\u00a0' + mark + ' '));
      expect(single.gap).toBeCloseTo(split.gap, 6);
      expect(single.stretch).toBeCloseTo(split.stretch, 6);
    }
  }
});

test('a single no-break space between letters keeps its width across runs', () => {
  for (const mode of [11, 12, 14, 15]) {
    const line = firstLine(mode, run('\u00a0'));
    expect(line.gap).toBeCloseTo(4, 6);
    expect(line.stretch).toBeGreaterThan(0);
  }
});
