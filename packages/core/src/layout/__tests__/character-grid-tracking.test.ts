// The character pitch of a document grid: `w:docGrid/@w:charSpace` (CT_DocGrid, ECMA-376 Part 1
// §17.6.5) under the type `linesAndChars` (ST_DocGrid, §17.18.14), and the run opt-out
// `w:rPr/w:snapToGrid` (CT_OnOff, §17.3.2.34).
import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { paintSemanticLayout } from '../../output/semantic-paint.ts';
import { characterGridCascade } from '../character-grid-cascade.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { layoutDerivedSpacingStyleForEditing } from '../layout-derived-spacing.ts';
import { parseSectionProperties, sectionCharacterGridPt } from '../section-properties.ts';
import { caretAt } from '../semantic-interaction.ts';
import { createLayoutSession, layoutSemanticDocument } from '../semantic-layout.ts';
import type { SemanticLayout, StyleSpanRecord, TextMeasurer } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// Every character is 10 pt, plus the character spacing per UTF-16 unit.
const measurer: TextMeasurer = {
  measure: (text, style) =>
    [...text.replace(/\p{M}/gu, '')].length * 10 + text.length * style.characterSpacingPt,
  lineMetrics: () => ({ height: 14, baseline: 11 }),
};
function part(name: string, xml: string): OoxmlPart {
  const read = readOoxmlPart(xml, { name, contentType: 'application/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}
const documentPart = (body: string) =>
  part('/word/document.xml', `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);
const run = (text: string, rPr = '') =>
  `<w:r><w:rPr><w:sz w:val="20"/>${rPr}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
// Automatic spacing between scripts is off, so only the grid changes an advance.
const paragraph = (runs: string, pPr = '') =>
  `<w:p><w:pPr>${pPr}<w:autoSpaceDE w:val="0"/><w:autoSpaceDN w:val="0"/></w:pPr>${runs}</w:p>`;
const section = (grid: string, width = 9000) =>
  `<w:sectPr><w:pgSz w:w="${width}" w:h="16000"/><w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/>${grid}</w:sectPr>`;
const charGrid = (space: number | string, type = 'linesAndChars') =>
  `<w:docGrid w:type="${type}" w:linePitch="312" w:charSpace="${space}"/>`;
// CT_OnOff, ECMA-376 Part 1 §17.15.3.3.
const BALANCED = '<w:balanceSingleByteDoubleByteWidth/>';

interface Options {
  readonly grid?: string;
  readonly compat?: string;
  readonly styles?: string;
  readonly mode?: number;
  readonly measurer?: TextMeasurer;
}
function cascade({ compat = '', styles = '', mode = 15 }: Options = {}) {
  return buildStyleCascadeTable(
    part('/word/styles.xml', `<w:styles xmlns:w="${W}">${styles}</w:styles>`).root,
    undefined,
    part(
      '/word/settings.xml',
      `<w:settings xmlns:w="${W}"><w:compat>${compat}<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/></w:compat></w:settings>`
    ).root
  );
}
function lay(body: string, options: Options = {}): SemanticLayout {
  return layoutSemanticDocument(documentPart(body + section(options.grid ?? charGrid(4096))), 1, {
    measurer: options.measurer ?? measurer,
    compatibilityMode: options.mode ?? 15,
    styleCascade: cascade(options),
  });
}
function paragraphSpans(layout: SemanticLayout): StyleSpanRecord[][] {
  return layout.pages.flatMap((page) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph' ? [fragment.lines.flatMap((line) => [...line.spans])] : []
    )
  );
}
const spansOf = (body: string, options?: Options) => paragraphSpans(lay(body, options))[0]!;
const advance = (spans: readonly StyleSpanRecord[]) =>
  spans.reduce((sum, span) => sum + span.box.width, 0);
/** What the grid adds to the natural 10 pt advances of `text`. */
const added = (text: string, options?: Options, rPr = '') =>
  advance(spansOf(paragraph(run(text, rPr)), options)) - [...text].length * 10;
/** The start of the last character, from the start of the line. */
function lastStart(spans: readonly StyleSpanRecord[]): number {
  const last = spans.at(-1)!;
  return (
    last.box.x +
    (last.text.length > 1 ? measurer.measure(last.text.slice(0, -1), last.style) : 0) -
    spans[0]!.box.x
  );
}

describe('the section pitch', () => {
  const pitch = (attributes: string) =>
    sectionCharacterGridPt(
      parseSectionProperties(
        documentPart(`<w:sectPr><w:docGrid ${attributes}/></w:sectPr>`).root.children[0]!
          .children![0] as never
      )
    );

  test('reads signed 1/4096 points under linesAndChars only', () => {
    expect(pitch('w:type="linesAndChars" w:charSpace="4096"')).toBe(1);
    expect(pitch('w:type="linesAndChars" w:charSpace="-849"')).toBeCloseTo(-0.2073, 4);
    expect(pitch('w:type="linesAndChars"')).toBeUndefined();
    expect(pitch('w:type="linesAndChars" w:charSpace="0"')).toBeUndefined();
    for (const type of ['w:type="lines"', 'w:type="default"', 'w:type="snapToChars"', ''])
      expect(pitch(`${type} w:charSpace="4096"`)).toBeUndefined();
  });

  test.each(['1.5', '1e9', 'NaN', 'Infinity', '', '0x10', '9999999', '-9999999', '99999999999'])(
    'ignores the unusable value %p',
    (value) => {
      expect(pitch(`w:type="linesAndChars" w:charSpace="${value}"`)).toBeUndefined();
      expect(added('漢字', { grid: charGrid(value) })).toBe(0);
    }
  );
});

describe('East Asian text on a character grid', () => {
  test.each([
    ['漢字漢字漢字漢字', 4096, 7],
    ['かなカナかなカナ', 4096, 7],
    ['１２３４５６７８', 4096, 7],
    ['漢字漢字漢字漢字', -849, -1.451],
  ])('%s at %p moves its last character by %p pt', (text, space, moved) => {
    const plain = spansOf(paragraph(run(text)), { grid: '' });
    const spans = spansOf(paragraph(run(text)), { grid: charGrid(space) });
    expect(spans[0]!.box.x).toBe(plain[0]!.box.x);
    expect(lastStart(spans) - lastStart(plain)).toBeCloseTo(moved, 3);
  });

  test('the pitch continues across runs of one character', () => {
    const spans = spansOf(paragraph([...'漢字漢字漢字漢字'].map((text) => run(text)).join('')));
    expect(lastStart(spans)).toBeCloseTo(77, 6);
  });

  test('the pitch does not depend on the font size and joins authored spacing', () => {
    expect(added('漢字漢字', {}, '<w:sz w:val="40"/>')).toBeCloseTo(4, 6);
    expect(added('漢字漢字', {}, '<w:spacing w:val="40"/>')).toBeCloseTo(12, 6);
  });

  test('authored spacing that cancels the pitch leaves natural advances', () => {
    const spans = spansOf(paragraph(run('漢字漢字', '<w:spacing w:val="-20"/>')));
    expect(advance(spans)).toBeCloseTo(40, 6);
    for (const span of spans)
      expect(layoutDerivedSpacingStyleForEditing(span.style).characterSpacingPt).toBe(-1);
  });

  test('an editing read sees authored spacing only', () => {
    for (const [rPr, authored] of [
      ['', 0],
      ['<w:spacing w:val="40"/>', 2],
    ] as const)
      for (const span of spansOf(paragraph(run('漢字ab', rPr)), { compat: BALANCED }))
        expect(layoutDerivedSpacingStyleForEditing(span.style).characterSpacingPt).toBe(authored);
  });

  test('a supplementary ideograph and a base with a mark take one pitch each', () => {
    expect(added('𠀀𠀁漢')).toBeCloseTo(3, 6);
    // One span per supplementary ideograph: paint spaces it once, layout per UTF-16 unit.
    expect(spansOf(paragraph(run('𠀀𠀁漢'))).map((span) => span.text)).toEqual(['𠀀', '𠀁', '漢']);
    expect(advance(spansOf(paragraph(run('e\u0301x'))))).toBeCloseTo(22, 6);
  });

  test('carets and painted spacing follow the published advances', () => {
    const layout = lay(paragraph(run('漢𠀀字e\u0301漢')));
    const spans = paragraphSpans(layout)[0]!;
    for (const span of spans) {
      const { paragraphId, start } = span.range;
      expect(caretAt(layout, { paragraphId, offset: start }, measurer)!.x).toBeCloseTo(
        span.box.x,
        6
      );
    }
    const host = document.createElement('div');
    paintSemanticLayout(host, layout, { scale: 1 });
    // A browser adds letter spacing once per character, so each one paints the whole pitch.
    const painted = [...host.querySelectorAll<HTMLElement>('.docx-line [data-start]')];
    expect(painted).toHaveLength(spans.length);
    for (const element of painted) expect(element.style.letterSpacing).toBe('1px');
  });

  test.each([
    ['a kana with a sound mark', 'か\u3099'],
    ['a supplementary ideograph with a sound mark', '𠀀\u3099'],
    ['an ideograph with a combining acute', '漢\u0301'],
    ['a supplementary ideograph with a combining acute', '𠀀\u0301'],
  ])('%s is one span with one pitch', (_name, cluster) => {
    const layout = lay(paragraph(run(`漢${cluster}字`)));
    const spans = paragraphSpans(layout)[0]!;
    expect(spans.map((span) => span.text)).toEqual(['漢', cluster, '字']);
    const host = document.createElement('div');
    paintSemanticLayout(host, layout, { scale: 1 });
    const painted = [...host.querySelectorAll<HTMLElement>('.docx-line [data-start]')];
    expect(painted).toHaveLength(3);
    spans.forEach((span, index) => {
      const { paragraphId, start } = span.range;
      const { x } = caretAt(layout, { paragraphId, offset: start }, measurer)!;
      expect(span.box.width).toBeCloseTo(11, 6);
      expect(x - spans[0]!.box.x).toBeCloseTo(11 * index, 6);
      expect(Number.parseFloat(painted[index]!.style.letterSpacing)).toBeCloseTo(1, 6);
    });
  });

  test('a sound mark in its own run adds no pitch and paints over its pitched base', () => {
    const face: TextMeasurer = { ...measurer, inkBounds: () => ({ left: 1, right: 9 }) };
    const spans = spansOf(paragraph(run('か') + run('\u3099') + run('漢')), { measurer: face });
    expect(spans.map((span) => span.text)).toEqual(['か', '\u3099', '漢']);
    expect(spans.map((span) => span.box.width)).toEqual([11, 0, 11]);
    expect(spans.map((span) => span.box.x - spans[0]!.box.x)).toEqual([0, 11, 11]);
    // The mark moves back by the base advance, pitch included, to the origin of its base.
    expect(spans.map((span) => span.glyphOffsetPt)).toEqual([undefined, -11, undefined]);
  });

  test('a sound mark in a cell of its own shares one pitch with its base', () => {
    // A face that draws the mark beside its base: every character has a 10 pt cell.
    const face: TextMeasurer = {
      ...measurer,
      measure: (text, style) => [...text].length * 10 + text.length * style.characterSpacingPt,
    };
    const layout = lay(paragraph(run('あか\u3099あ')), { measurer: face });
    const spans = paragraphSpans(layout)[0]!;
    const origin = spans[0]!.box.x;
    expect(spans.map((span) => span.text)).toEqual(['あ', 'か', '\u3099', 'あ']);
    expect(spans.map((span) => span.box.x - origin)).toEqual([0, 11, 21.5, 32]);
    expect(advance(spans)).toBeCloseTo(43, 6);
    // The caret stops on both sides of the cluster.
    const { paragraphId } = spans[0]!.range;
    const caret = (offset: number) => caretAt(layout, { paragraphId, offset }, face)!.x - origin;
    expect([0, 1, 3, 4].map(caret)).toEqual([0, 11, 32, 43]);
  });

  test('balanced tracking doubles authored spacing, not the pitch', () => {
    expect(added('漢字', { compat: BALANCED }, '<w:spacing w:val="20"/>')).toBeCloseTo(6, 6);
  });

  test('a condensing pitch of a full em leaves the text as it is', () => {
    expect(added('漢字漢字', { grid: charGrid(-40960) })).toBe(0);
  });
});

describe('opting out', () => {
  const OFF = '<w:snapToGrid w:val="0"/>';
  test('a run opts out directly, and its neighbors keep the pitch', () => {
    expect(added('漢字漢字', {}, OFF)).toBe(0);
    expect(advance(spansOf(paragraph(run('漢字') + run('漢字', OFF) + run('漢字'))))).toBeCloseTo(
      64,
      6
    );
  });

  test('a run opts out through a style or the document defaults, and can opt in again', () => {
    const style = `<w:style w:type="character" w:styleId="Off"><w:name w:val="Off"/><w:rPr>${OFF}</w:rPr></w:style>`;
    const paragraphStyle = `<w:style w:type="paragraph" w:styleId="P"><w:name w:val="P"/><w:rPr>${OFF}</w:rPr></w:style>`;
    const defaults = `<w:docDefaults><w:rPrDefault><w:rPr>${OFF}</w:rPr></w:rPrDefault></w:docDefaults>`;
    expect(added('漢字漢字', { styles: style }, '<w:rStyle w:val="Off"/>')).toBe(0);
    expect(
      advance(
        spansOf(paragraph(run('漢字漢字'), '<w:pStyle w:val="P"/>'), { styles: paragraphStyle })
      )
    ).toBe(40);
    expect(added('漢字漢字', { styles: defaults })).toBe(0);
    expect(added('漢字漢字', { styles: defaults }, '<w:snapToGrid/>')).toBeCloseTo(4, 6);
  });

  test('a paragraph opt-out changes the line grid only', () => {
    expect(
      lastStart(spansOf(paragraph(run('漢字漢字漢字漢字'), OFF), { grid: charGrid(-849) }))
    ).toBeCloseTo(70 - 1.451, 3);
  });

  test.each(['default', 'lines', 'snapToChars'])('the grid type %s adds nothing', (type) => {
    expect(added('漢字ab', { grid: charGrid(4096, type) })).toBe(0);
  });
});

describe('mixed text', () => {
  const FE_LAYOUT = '<w:useFELayout/>';
  const UNBALANCED = '<w:balanceSingleByteDoubleByteWidth w:val="0"/>';
  // Balanced widths alone decide the ASCII pitch; `w:useFELayout` does not change it.
  describe.each([14, 15])('compatibility mode %p', (mode) => {
    test.each([
      ['neither setting', '', 1],
      ['balanced widths alone', BALANCED, 0.5],
      ['the East Asian layout alone', FE_LAYOUT, 1],
      ['both settings', BALANCED + FE_LAYOUT, 0.5],
      ['balanced widths off', UNBALANCED, 1],
      ['balanced widths off and the East Asian layout on', UNBALANCED + FE_LAYOUT, 1],
      ['the East Asian layout off', `${BALANCED}<w:useFELayout w:val="0"/>`, 0.5],
    ])('%s', (_name, compat, ascii) => {
      const moved = (text: string) => {
        const start = (space: number) =>
          lastStart(spansOf(paragraph(run(text)), { grid: charGrid(space), compat, mode }));
        return start(4096) - start(0);
      };
      expect(moved('12345678')).toBeCloseTo(7 * ascii, 6);
      expect(moved('ABCD ABCD')).toBeCloseTo(8 * ascii, 6);
      expect(moved('１２３４５６７８')).toBeCloseTo(7, 6);
      expect(moved('漢字漢字漢字漢字')).toBeCloseTo(7, 6);
    });
  });

  test('balanced widths halve Latin letters, ASCII digits and ASCII spaces', () => {
    expect(added('abcd', { compat: BALANCED })).toBeCloseTo(2, 6);
    expect(added('1234', { compat: BALANCED })).toBeCloseTo(2, 6);
    expect(added('ab cd', { compat: BALANCED })).toBeCloseTo(2.5, 6);
    expect(added('１２３４', { compat: BALANCED })).toBeCloseTo(4, 6);
    expect(added('漢字ab１2', { compat: BALANCED })).toBeCloseTo(4.5, 6);
    expect(added('𠀀a', { compat: BALANCED })).toBeCloseTo(1.5, 6);
  });

  test('a separate East Asian face does not change the pitch', () => {
    const fonts =
      '<w:rFonts w:ascii="Liberation Sans" w:hAnsi="Liberation Sans" w:eastAsia="Noto Sans CJK JP"/>';
    expect(added('漢字ab１2', { compat: BALANCED }, fonts)).toBeCloseTo(4.5, 6);
    // The balanced space has its own natural width, so compare with the same text off the grid.
    const natural = added('漢字 １２', { compat: BALANCED, grid: '' }, fonts);
    expect(added('漢字 １２', { compat: BALANCED }, fonts) - natural).toBeCloseTo(4.5, 6);
  });

  test('a balanced space keeps its width and adds half the pitch', () => {
    const width = (grid: string) =>
      advance(spansOf(paragraph(run('漢 字')), { grid, compat: BALANCED }));
    expect(width(charGrid(4096)) - width('')).toBeCloseTo(2.5, 6);
  });

  test('tabs and page numbers keep their advances', () => {
    const body = paragraph(
      '<w:r><w:t>漢</w:t></w:r><w:r><w:tab/></w:r>' +
        '<w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple>'
    );
    const last = (grid: string) => spansOf(body, { grid }).at(-1)!;
    expect(last(charGrid(4096)).box.x).toBe(last('').box.x);
    expect(last(charGrid(4096)).style.characterSpacingPt).toBe(0);
  });
});

describe('reflow and sections', () => {
  test('the pitch decides where a line wraps', () => {
    const lines = (space: number) => {
      const layout = layoutSemanticDocument(
        // 100 pt of text width: ten characters without a pitch.
        documentPart(paragraph(run('漢'.repeat(20))) + section(charGrid(space), 3000)),
        1,
        { measurer, compatibilityMode: 15, styleCascade: cascade() }
      );
      const fragment = layout.pages[0]!.fragments[0]!;
      if (fragment.kind !== 'paragraph') throw new Error('expected a paragraph');
      return fragment.lines.map((line) =>
        line.spans.reduce((sum, span) => sum + span.text.length, 0)
      );
    };
    expect(lines(0)).toEqual([10, 10]);
    expect(lines(8192)).toEqual([8, 8, 4]);
  });

  test('a table cell takes the pitch in its text and its automatic width', () => {
    const cellWidth = (grid: string) => {
      const layout = lay(
        `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="200"/></w:tblGrid><w:tr><w:tc>${paragraph(run('abcdefgh'))}</w:tc></w:tr></w:tbl>${paragraph('')}`,
        { grid }
      );
      const table = layout.pages[0]!.fragments.find((fragment) => fragment.kind === 'table');
      if (table?.kind !== 'table') throw new Error('expected a table');
      return table.rows[0]!.cells[0]!.box.width;
    };
    expect(cellWidth(charGrid(4096)) - cellWidth('')).toBeCloseTo(8, 6);
  });

  const TEXT = paragraph(run('漢字漢字'));
  const sections = (first: string, last: string) =>
    `${TEXT}<w:p><w:pPr>${section(first)}</w:pPr></w:p>${TEXT}${section(last)}`;
  const widths = (layout: SemanticLayout) =>
    paragraphSpans(layout)
      .filter((spans) => spans.length > 0 && spans[0]!.text !== '')
      .map((spans) => Math.round(advance(spans) * 1000) / 1000);

  test('each section keeps its own pitch, cold and warm', () => {
    const cache = createParagraphLayoutCache();
    const session = createLayoutSession();
    const styleCascade = cascade();
    const options = { measurer, compatibilityMode: 15, styleCascade };
    const steps = [
      [charGrid(4096), charGrid(-2048), 44, 38],
      [charGrid(4096), '', 44, 40],
      ['', charGrid(4096), 40, 44],
      [charGrid(-2048), charGrid(4096), 38, 44],
      ['', '', 40, 40],
    ] as const;
    steps.forEach(([first, last, one, two], index) => {
      const body = documentPart(sections(first, last));
      const warm = layoutSemanticDocument(body, index + 1, { ...options, cache, session });
      const cold = layoutSemanticDocument(body, index + 1, options);
      expect(widths(warm)).toEqual([one, two]);
      expect(widths(cold)).toEqual([one, two]);
      expect(JSON.stringify(warm.pages)).toBe(JSON.stringify(cold.pages));
    });
  });

  test('an unchanged pass reuses the pages of a section with a pitch', () => {
    const options = {
      measurer,
      compatibilityMode: 15,
      styleCascade: cascade(),
      cache: createParagraphLayoutCache(),
      session: createLayoutSession(),
    };
    const body = documentPart(TEXT + section(charGrid(4096)));
    const first = layoutSemanticDocument(body, 1, options);
    const second = layoutSemanticDocument(body, 2, options);
    expect(second.pages[0]).toBe(first.pages[0]!);
  });

  test('each pitch has one cascade, and no pitch keeps the document cascade', () => {
    const base = cascade();
    expect(characterGridCascade(base, undefined)).toBe(base);
    expect(characterGridCascade(base, 0)).toBe(base);
    const one = characterGridCascade(base, 1)!;
    expect(characterGridCascade(base, 1)).toBe(one);
    expect(one.cacheToken).not.toBe(base.cacheToken);
    expect(one.cacheToken).not.toBe(characterGridCascade(base, -1)!.cacheToken);
    expect(base.typography?.characterGridPt).toBeUndefined();
  });
});
