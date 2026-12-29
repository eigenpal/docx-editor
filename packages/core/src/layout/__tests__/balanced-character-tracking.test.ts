// With balanced single-byte and double-byte widths (`w:balanceSingleByteDoubleByteWidth`,
// CT_OnOff, ECMA-376 Part 1 §17.15.3.3), authored character spacing (`w:rPr/w:spacing`,
// CT_SignedTwipsMeasure, §17.3.2.35) counts twice after full-width characters, in every
// compatibility mode and whatever font the document defaults name.
import { describe, expect, test } from 'bun:test';
import { COMPAT_SETTING_URI } from '../compatibility/compatibility-profile.ts';
import { loadBody } from './float-over-table-harness.ts';
import { readOoxmlPart } from '../../store/index.ts';
import { doubleBalancedTracking } from '../balanced-character-tracking.ts';
import { DEFAULT_CJK_TYPOGRAPHY } from '../cjk-typography.ts';
import type { FieldAwarePiece } from '../field-pieces.ts';
import {
  layoutDerivedSpacingStyleForEditing,
  withLayoutDerivedSpacing,
} from '../layout-derived-spacing.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import { caretAt } from '../semantic-interaction.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type TextMeasurer } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// Every character is 10 pt before `w:w`, plus the character spacing per UTF-16 unit.
const measurer: TextMeasurer = {
  measure: (text, style) =>
    ([...text.replace(/\p{M}/gu, '')].length * 10 * style.horizontalScalePercent) / 100 +
    text.length * style.characterSpacingPt,
  lineMetrics: () => ({ height: 14, baseline: 11 }),
};
function part(name: string, xml: string) {
  const read = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!read.ok) throw Error(read.reason);
  return read.part;
}
const run = (text: string, spacing = 10, extra = '') =>
  `<w:r><w:rPr><w:rFonts w:ascii="Batang" w:hAnsi="Batang" w:eastAsia="Batang"/><w:spacing w:val="${spacing}"/>${extra}<w:sz w:val="20"/></w:rPr>` +
  `<w:t xml:space="preserve">${text}</w:t></w:r>`;
interface Options {
  readonly balanced?: boolean;
  readonly mode?: number;
  readonly width?: number;
  readonly jc?: string;
}
function layoutBody(body: string, { balanced = true, mode = 15, width = 400 }: Options = {}) {
  const styleCascade = buildStyleCascadeTable(
    part(
      '/word/styles.xml',
      // Defaults without an East Asian face widen no space, and still double the spacing.
      `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:eastAsia="Liberation Sans"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>`
    ).root,
    undefined,
    part(
      '/word/settings.xml',
      `<w:settings xmlns:w="${W}"><w:compat>${balanced ? '<w:balanceSingleByteDoubleByteWidth/>' : ''}` +
        `<w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="${mode}"/></w:compat></w:settings>`
    ).root
  );
  return layoutSemanticDocument(
    loadBody(
      `${body}<w:sectPr><w:pgSz w:w="${(width + 50) * 20}" w:h="6000"/>` +
        '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>'
    ),
    1,
    { measurer, compatibilityMode: mode, styleCascade }
  );
}
const paragraph = (runs: string, jc = 'left') =>
  `<w:p><w:pPr><w:jc w:val="${jc}"/><w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/></w:pPr>${runs}</w:p>`;
const lay = (runs: string, options: Options = {}) =>
  layoutBody(paragraph(runs, options.jc), options);
const widthOf = (runs: string, options: Options = {}) =>
  linesOf(lay(runs, options))[0]!.spans.reduce((sum, span) => sum + span.box.width, 0);

describe('which characters count their spacing twice', () => {
  test.each(['青青青青', 'かなかな', 'カナカナ', 'ＡＡＡＡ', '１２３４', '，。、「', 'ー々〇・'])(
    '%s takes double spacing',
    (text) => {
      expect(widthOf(run(text, 10))).toBeCloseTo(40 + 4 * 1, 6);
      expect(widthOf(run(text, -8))).toBeCloseTo(40 - 4 * 0.8, 6);
      expect(widthOf(run(text, 0))).toBeCloseTo(40, 6);
      expect(widthOf(run(text, 10), { balanced: false })).toBeCloseTo(40 + 4 * 0.5, 6);
    }
  );

  test.each(['마마마마', 'ABAB', '1111', 'ｶﾅｶﾅ', '…………', 'ДдДд', 'ΩΩΩΩ', '\u3000\u3000\u3000青'])(
    '%s keeps single spacing',
    (text) => {
      const doubled = text.endsWith('青') ? 0.5 : 0;
      expect(widthOf(run(text, 10))).toBeCloseTo(40 + 4 * 0.5 + doubled, 6);
    }
  );

  test.each([11, 12, 14, 15])('mode %p doubles it, and scaling leaves it unscaled', (mode) => {
    expect(widthOf(run('青青', 10), { mode })).toBeCloseTo(22, 6);
    expect(widthOf(run('青青', 10, '<w:w w:val="80"/>'), { mode })).toBeCloseTo(18, 6);
  });

  test('a mixed run doubles only its full-width part and keeps every offset', () => {
    const spans = linesOf(lay(run('青青AB마，')))[0]!.spans;
    expect(spans.map((span) => span.text).join('')).toBe('青青AB마，');
    let offset = 0;
    for (const span of spans) {
      expect(span.range.start).toBe(offset);
      offset = span.range.end;
    }
    expect(widthOf(run('青青AB마，'))).toBeCloseTo(60 + 3 * 1 + 3 * 0.5, 6);
    // Each run counts its own spacing.
    expect(widthOf(run('青', 10) + run('青', 0) + run('青', -8))).toBeCloseTo(30.2, 6);
  });

  test('a cluster of several units stays whole with its own spacing', () => {
    // The base, its variation selector, and both halves of a supplementary ideograph count once per unit.
    for (const text of ['青葛\ufe00青', '青\u{20000}青']) {
      const spans = linesOf(lay(run(text)))[0]!.spans;
      expect(spans.map((span) => span.text)).toContain([...text].slice(1, -1).join(''));
      expect(widthOf(run(text))).toBeCloseTo(33, 6);
    }
  });

  test('fitted text keeps its stated width', () => {
    const fitted = run('青青青', 10, '<w:fitText w:val="1000" w:id="1"/>');
    expect(widthOf(fitted)).toBeCloseTo(50, 6);
  });

  test('a field result doubles its spacing', () => {
    const field = `<w:fldSimple w:instr=" MERGEFIELD Name ">${run('青青A')}</w:fldSimple>`;
    expect(widthOf(field)).toBeCloseTo(32.5, 6);
  });
});

describe('the doubled spacing reaches every reader', () => {
  test('the caret follows it', () => {
    const result = lay(run('青青A'));
    const { paragraphId } = linesOf(result)[0]!.range;
    const x = [0, 1, 2, 3].map((offset) => caretAt(result, { paragraphId, offset }, measurer)!.x);
    expect(x.map((value) => Math.round((value - x[0]!) * 1000) / 1000)).toEqual([0, 11, 22, 32.5]);
  });

  test('line breaks and right alignment use it', () => {
    const text = run('青'.repeat(8));
    // Eight characters are 84 pt with single spacing and 88 pt with double.
    expect(linesOf(lay(text, { width: 86, balanced: false }))).toHaveLength(1);
    expect(linesOf(lay(text, { width: 86 }))).toHaveLength(2);
    const line = linesOf(lay(text, { width: 100, jc: 'right' }))[0]!;
    const last = line.spans.at(-1)!;
    expect(last.box.x + last.box.width - line.spans[0]!.box.x).toBeCloseTo(88, 6);
  });

  test('table AutoFit uses it', () => {
    const cell = (text: string) =>
      `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${paragraph(run(text, 100))}</w:tc>`;
    const table = `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="200"/></w:tblGrid><w:tr>${cell('青青青青')}</w:tr></w:tbl>${paragraph('')}`;
    const cellWidth = (balanced: boolean) => {
      const fragment = layoutBody(table, { balanced })
        .pages.flatMap((page) => page.fragments)
        .find((candidate) => candidate.kind === 'table')!;
      return (fragment as unknown as { box: { width: number } }).box.width;
    };
    // Four characters with 5 pt of spacing each: 5 pt more per character when balanced.
    expect(cellWidth(true) - cellWidth(false)).toBeCloseTo(20, 1);
  });
});

describe('the authored spacing stays the source value', () => {
  const style = { ...DEFAULT_RUN_STYLE, characterSpacingPt: 0.5 };
  const piece = { text: '青青A', start: 3, end: 6, props: [], style } as unknown as FieldAwarePiece;
  const balanced = {
    ...DEFAULT_CJK_TYPOGRAPHY,
    settings: { strict: false, balancedWidths: true as const },
  };

  test('editing reads the authored spacing, also after line fitting', () => {
    const [full, latin] = doubleBalancedTracking([piece], balanced);
    expect([full!.start, full!.end, latin!.start, latin!.end]).toEqual([3, 5, 5, 6]);
    expect(full!.style.characterSpacingPt).toBe(1);
    expect(latin!.style).toBe(style);
    expect(layoutDerivedSpacingStyleForEditing(full!.style)).toEqual(style);
    const fitted = withLayoutDerivedSpacing(full!.style, -2);
    expect(layoutDerivedSpacingStyleForEditing(fitted)).toEqual(style);
  });

  test('text with nothing to double keeps its pieces', () => {
    const off = [piece];
    expect(doubleBalancedTracking(off, DEFAULT_CJK_TYPOGRAPHY)).toBe(off);
    const plain = [{ ...piece, style: DEFAULT_RUN_STYLE }];
    expect(doubleBalancedTracking(plain, balanced)).toBe(plain);
    const latin = [{ ...piece, text: 'ABC' }];
    expect(doubleBalancedTracking(latin, balanced)).toBe(latin);
  });
});
