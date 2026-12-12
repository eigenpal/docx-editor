// In a right-to-left paragraph (`w:bidi`, ECMA-376 Part 1 17.3.1.6), the right-to-left
// characters of a numbered marker (`w:lvlText`, 17.9.11), such as its period or parentheses,
// draw in the marker's complex-script face (`w:rFonts/@w:cs`, 17.3.2.26). The digits keep the
// Latin face, a bullet keeps its own face, and a left-to-right paragraph draws the whole
// marker in the Latin face. The taller face raises the first line by its ascent.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/index.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { usedNumberingFontFamilies } from '../synthesized-font-families.ts';
import {
  paragraphFragmentsOf,
  type ListMarkerRecord,
  type TextMeasurer,
} from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function part(xml: string) {
  const parsed = readOoxmlPart(xml, { name: '/word/document.xml', contentType: 'app/xml' });
  if (!parsed.ok) throw Error(parsed.reason);
  return parsed.part;
}

/** "Tall" has twice the box of "Latin" at the same size, and wider glyphs. */
const measurer: TextMeasurer = {
  measure: (text, style) =>
    text.length * style.fontSizePt * (style.fontFamily === 'Tall' ? 1 : 0.5),
  lineMetrics: (style) =>
    style.fontFamily === 'Tall'
      ? { height: style.fontSizePt * 2.4, baseline: style.fontSizePt * 1.8 }
      : { height: style.fontSizePt * 1.2, baseline: style.fontSizePt * 0.9 },
};

const FONTS = '<w:rFonts w:ascii="Latin" w:hAnsi="Latin" w:cs="Tall"/>';
const level = (id: number, fmt: string, text: string, rPr = FONTS) =>
  `<w:abstractNum w:abstractNumId="${id}"><w:lvl w:ilvl="0"><w:start w:val="1"/>` +
  `<w:numFmt w:val="${fmt}"/><w:lvlText w:val="${text}"/><w:lvlJc w:val="left"/>` +
  `<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr><w:rPr>${rPr}</w:rPr></w:lvl></w:abstractNum>` +
  `<w:num w:numId="${id}"><w:abstractNumId w:val="${id}"/></w:num>`;
const numberingRoot = part(
  `<w:numbering xmlns:w="${W}">${level(1, 'decimal', '%1.')}${level(2, 'decimal', '(%1)')}` +
    `${level(3, 'bullet', '•')}${level(4, 'decimal', '%1.', '<w:rFonts w:ascii="Latin" w:hAnsi="Latin" w:cs="Latin"/>')}` +
    `${level(5, 'decimal', '%1')}</w:numbering>`
).root;
const numberingIndex = buildNumberingIndex(numberingRoot);
const stylesRoot = part(
  `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults>` +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>'
).root;
const styleCascade = buildStyleCascadeTable(stylesRoot);

function paragraph(numId: number, bidi: boolean): string {
  const pPr = `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr>${bidi ? '<w:bidi/>' : ''}`;
  const run =
    '<w:r><w:rPr><w:rFonts w:ascii="Latin" w:hAnsi="Latin" w:cs="Latin"/></w:rPr><w:t>Item</w:t></w:r>';
  return `<w:p><w:pPr>${pPr}</w:pPr>${run}</w:p>`;
}

function layOut(numId: number, bidi: boolean) {
  const layout = layoutSemanticDocument(
    part(`<w:document xmlns:w="${W}"><w:body>${paragraph(numId, bidi)}</w:body></w:document>`),
    0,
    { measurer, numberingIndex, styleCascade }
  );
  const fragment = [...paragraphFragmentsOf(layout.pages[0]!)].find((entry) => entry.marker)!;
  return { marker: fragment.marker as ListMarkerRecord, line: fragment.lines[0]! };
}

/** The face of each marker piece, in visual order, keyed by its text. */
function faces(marker: ListMarkerRecord): readonly string[] {
  return (marker.pieces ?? [{ text: marker.text, style: marker.style }]).map(
    (piece) => `${piece.text}:${piece.style.fontFamily}`
  );
}

describe('the complex-script face of a list marker', () => {
  test('a right-to-left paragraph draws the period in the complex-script face', () => {
    const { marker, line } = layOut(1, true);
    expect(faces(marker)).toEqual(['.:Tall', '1:Latin']);
    // The marker box holds both faces' advances: 0.5 em of Latin, 1 em of Tall.
    expect(marker.box.width).toBeCloseTo(10 + 5, 6);
    // The taller face's ascent raises the first line.
    expect(line.baseline).toBeCloseTo(18, 6);
  });

  test('parentheses resolve right to left and take the complex-script face', () => {
    expect(faces(layOut(2, true).marker)).toEqual(
      [')', '1', '('].map((text, index) => `${text}:${index === 1 ? 'Latin' : 'Tall'}`)
    );
  });

  test('a left-to-right paragraph keeps the whole marker in the Latin face', () => {
    const { marker, line } = layOut(1, false);
    expect(faces(marker)).toEqual(['1.:Latin']);
    expect(line.baseline).toBeCloseTo(9, 6);
  });

  test('a bullet keeps its face in a right-to-left paragraph', () => {
    const { marker } = layOut(3, true);
    expect(marker.style.fontFamily).toBe('Latin');
    expect(marker.pieces?.some((piece) => piece.style.fontFamily === 'Tall') ?? false).toBe(false);
  });

  test('a complex-script face equal to the Latin face changes nothing', () => {
    const { marker, line } = layOut(4, true);
    expect(marker.pieces?.every((piece) => piece.style.fontFamily === 'Latin') ?? true).toBe(true);
    expect(line.baseline).toBeCloseTo(9, 6);
  });

  test('font loading asks for the complex-script face of a right-to-left marker only', () => {
    const families = (bidi: boolean) =>
      usedNumberingFontFamilies(
        [
          part(`<w:document xmlns:w="${W}"><w:body>${paragraph(1, bidi)}</w:body></w:document>`)
            .root,
        ],
        numberingRoot,
        stylesRoot,
        { major: null, minor: null, majorEastAsia: null, minorEastAsia: null }
      );
    expect(families(true)).toContain('Tall');
    expect(families(false)).not.toContain('Tall');
  });

  test('a marker of digits only keeps the Latin face', () => {
    const { marker, line } = layOut(5, true);
    expect(faces(marker)).toEqual(['1:Latin']);
    expect(line.baseline).toBeCloseTo(9, 6);
  });
});
