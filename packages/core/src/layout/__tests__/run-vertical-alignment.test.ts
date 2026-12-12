// Vertical character alignment on a line (`w:textAlignment`, CT_TextAlignment, ECMA-376 Part 1,
// 17.3.1.39; ST_TextAlignment, 17.18.91). Under `center`, the middle of each run's ascent and
// descent meets the middle of the line's largest ascent and descent, and the line keeps its
// height. A list marker centers with the text: it moves by the difference of the two middles,
// and only the ascent it keeps above the text raises the line.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { buildNumberingIndex } from '../numbering-index.ts';
import type { ResolvedRunStyle } from '../run-style.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf, type TextMeasurer } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** Ascent and descent of each family. The text face has its middle 4pt above its baseline. */
const BANDS: Record<string, readonly [number, number]> = {
  Text: [11, 3],
  Big: [22, 6],
  Taller: [15, 3],
};

const measurer: TextMeasurer = {
  measure: (text) => text.length * 6,
  lineMetrics: (style: ResolvedRunStyle) => {
    const [ascent, descent] = BANDS[style.fontFamily ?? ''] ?? BANDS.Text!;
    return { height: ascent + descent, baseline: ascent };
  },
};

function partOf(xml: string, name: string): OoxmlPart {
  const part = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!part.ok) throw new Error(part.reason);
  return part.part;
}

const numbering = partOf(
  `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0">` +
    `<w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="o"/><w:lvlJc w:val="left"/>` +
    `<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr>` +
    `<w:rPr><w:rFonts w:ascii="Taller" w:hAnsi="Taller"/></w:rPr></w:lvl></w:abstractNum>` +
    `<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>`,
  '/word/numbering.xml'
);

const run = (text: string, family = 'Text') =>
  `<w:r><w:rPr><w:rFonts w:ascii="${family}" w:hAnsi="${family}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

function firstFragment(alignment: string | null, content: string, list = false) {
  const pPr =
    (list ? '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' : '') +
    (alignment ? `<w:textAlignment w:val="${alignment}"/>` : '');
  const document = partOf(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr>${pPr}</w:pPr>${content}</w:p></w:body></w:document>`,
    '/word/document.xml'
  );
  const layout = layoutSemanticDocument(document, 1, {
    measurer,
    numberingIndex: buildNumberingIndex(numbering.root),
  });
  return paragraphFragmentsOf(layout.pages[0]!)[0]!;
}

const shifts = (fragment: ReturnType<typeof firstFragment>) =>
  fragment.lines[0]!.spans.map((span) => [span.text, span.style.baselineShiftPt]);

describe('runs of different sizes on one line', () => {
  const mixed = run('small ') + run('BIG', 'Big') + run(' small');

  test('center raises the smaller runs to the middle of the tallest and keeps the line box', () => {
    const centered = firstFragment('center', mixed);
    const plain = firstFragment(null, mixed);
    // The tallest run's middle is 8pt above the baseline, the text's 4pt: the text rises 4pt.
    expect(shifts(centered)).toEqual([
      ['small ', 4],
      ['BIG', 0],
      [' ', 4],
      ['small', 4],
    ]);
    expect(centered.lines[0]!.box.height).toBe(plain.lines[0]!.box.height);
    expect(centered.lines[0]!.baseline).toBe(plain.lines[0]!.baseline);
  });

  test('auto and baseline keep every run on the baseline', () => {
    for (const alignment of [null, 'auto', 'baseline'])
      expect(shifts(firstFragment(alignment, mixed)).every(([, shift]) => shift === 0)).toBe(true);
  });
});

describe('a list marker whose face ascends further than the text', () => {
  test('center lowers the marker to the middle of the text and raises the line by the rest', () => {
    // The marker's middle is 6pt above its baseline and the text's 4pt: the marker drops 2pt,
    // so of its 4pt of extra ascent only 2pt raise the line.
    const fragment = firstFragment('center', run('item text'), true);
    expect(fragment.lines[0]!.baseline).toBe(13);
    expect(fragment.lines[0]!.markerDrop).toBe(2);
    expect(fragment.marker?.style.baselineShiftPt).toBe(-2);
  });

  test('baseline keeps the marker on the text baseline and raises the line by its excess', () => {
    const fragment = firstFragment('baseline', run('item text'), true);
    expect(fragment.lines[0]!.baseline).toBe(15);
    expect(fragment.lines[0]!.markerDrop).toBeUndefined();
    expect(fragment.marker?.style.baselineShiftPt).toBe(0);
  });
});
