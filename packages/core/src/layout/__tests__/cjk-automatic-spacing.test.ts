import { withAuthoredCjkGapMetric } from '../cjk-auto-spacing-metric-port.ts';
import { expect, test } from 'bun:test';
import { readOoxmlPart, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import {
  buildStyleCascadeTable,
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '@docx-editor.dev/core/layout';
import { caretAt } from '../semantic-interaction.ts';
import { paintSemanticLayout } from '../../output/semantic-paint.ts';
import { paintAutomaticGapFill } from '../../output/semantic-paint-automatic-gap.ts';
import { automaticTextGap } from '../cjk-automatic-spacing.ts';
import { withBalancedTracking, withLayoutDerivedSpacing } from '../layout-derived-spacing.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import { resolveCjkTypography } from '../cjk-typography.ts';
import { piecesOfParagraph } from '../field-projection.ts';
import { cjkParagraphBreaks } from '../cjk-paragraph-breaks.ts';
import { anchorLineStartsByModelOffset } from '../anchor-line-probe.ts';
import { breakParagraph } from '../paragraph-flow.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
// This deterministic fixture explicitly supplies an authored reverse metric.
const measurer = withAuthoredCjkGapMetric(
  createFixedMeasurer(6, 14),
  (style) => style.fontSizePt / 4
);
const geometry = (width = 160) => ({
  width: width + 20,
  height: 500,
  margin: { left: 10, right: 10, top: 10, bottom: 10 },
});
function part(xml: string, name = '/word/document.xml') {
  const read = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}
const run = (text: string, props = '') =>
  `<w:r><w:rPr><w:sz w:val="22"/>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const doc = (body: string, pPr = '') =>
  part(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr>${pPr}</w:pPr>${body}</w:p></w:body></w:document>`
  );
function layout(body: string, pPr = '', width = 160) {
  return layoutSemanticDocument(doc(body, pPr), 0, { measurer, geometry: geometry(width) });
}
const line = (value: ReturnType<typeof layout>) => value.pages[0]!.fragments[0]!.lines[0]!;
function gap(value: ReturnType<typeof layout>) {
  const s = line(value).spans;
  expect(s).toHaveLength(2);
  return s[1]!.box.x - s[0]!.box.x - s[0]!.box.width;
}
function geometryRows(value: ReturnType<typeof layout>) {
  return value.pages.flatMap((p) =>
    p.fragments.flatMap((f) =>
      f.lines.map((l) => ({
        text: l.spans.map((s) => s.text).join(''),
        spans: l.spans.map((s) => ({
          text: s.text,
          range: s.range,
          box: s.box,
          wrap: s.wrapAdvanceBefore ?? null,
        })),
      }))
    )
  );
}

test('automatic number spacing defaults on and changes real advance only', () => {
  const value = layout(run('1汉'));
  expect(gap(value)).toBeCloseTo(2.75, 8);
  const spans = line(value).spans;
  expect(spans.map((s) => s.text).join('')).toBe('1汉');
  expect(spans.map((s) => [s.range.start, s.range.end])).toEqual([
    [0, 1],
    [1, 2],
  ]);
  expect(spans[1]!.wrapAdvanceBefore).toBeUndefined();
});

test('automatic Latin spacing defaults on independently of number spacing', () => {
  expect(gap(layout(run('A汉')))).toBeCloseTo(2.75, 8);
  expect(gap(layout(run('1汉'), '<w:autoSpaceDN w:val="0"/>'))).toBeCloseTo(0, 8);
  expect(gap(layout(run('A汉'), '<w:autoSpaceDN w:val="0"/>'))).toBeCloseTo(2.75, 8);
  expect(gap(layout(run('A汉'), '<w:autoSpaceDE w:val="false"/>'))).toBeCloseTo(0, 8);
  expect(gap(layout(run('1汉'), '<w:autoSpaceDE w:val="false"/>'))).toBeCloseTo(2.75, 8);
});

test('source run seams do not add or lose automatic advances', () => {
  const a = layout(run('1汉2'));
  const b = layout(run('1') + run('汉') + run('2'));
  expect(geometryRows(b)).toEqual(geometryRows(a));
  expect(
    line(a).spans.at(-1)!.box.x + line(a).spans.at(-1)!.box.width - line(a).spans[0]!.box.x
  ).toBeCloseTo(23.5, 8);
});

test('automatic spacing participates in line fit without leading or trailing gaps', () => {
  const value = layout(run('1汉'), '', 14);
  const lines = value.pages[0]!.fragments[0]!.lines;
  expect(lines.map((l) => l.spans.map((s) => s.text).join(''))).toEqual(['1', '汉']);
  expect(value.pages[0]!.contentBox.x).toBe(10);
  expect(lines.map((l) => l.box.width)).toEqual([14, 14]);
  expect(lines.map((l) => l.spans[0]!.box.x - l.box.x)).toEqual([0, 0]);
  expect(
    lines.map((l) => l.spans.at(-1)!.box.x + l.spans.at(-1)!.box.width - l.spans[0]!.box.x)
  ).toEqual([6, 6]);
  expect(
    line(layout(run('1汉'), '<w:autoSpaceDN w:val="0"/>', 14))
      .spans.map((s) => s.text)
      .join('')
  ).toBe('1汉');
});

test('an inherited false remains false and a direct true overrides it', () => {
  const styles = part(
    `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:autoSpaceDN w:val="0"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style></w:styles>`,
    '/word/styles.xml'
  );
  const cascade = buildStyleCascadeTable(styles.root);
  const first = layoutSemanticDocument(doc(run('1汉'), '<w:pStyle w:val="Child"/>'), 0, {
    measurer,
    geometry: geometry(),
    styleCascade: cascade,
  });
  const second = layoutSemanticDocument(
    doc(run('1汉'), '<w:pStyle w:val="Child"/><w:autoSpaceDN/>'),
    0,
    { measurer, geometry: geometry(), styleCascade: cascade }
  );
  expect(gap(first)).toBeCloseTo(0, 8);
  expect(gap(second)).toBeCloseTo(2.75, 8);
});

test('docDefaults false reaches paragraphs without a direct style', () => {
  const styles = part(
    `<w:styles xmlns:w="${W}"><w:docDefaults><w:pPrDefault><w:pPr><w:autoSpaceDE w:val="off"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>`,
    '/word/styles.xml'
  );
  const value = layoutSemanticDocument(doc(run('A汉')), 0, {
    measurer,
    geometry: geometry(),
    styleCascade: buildStyleCascadeTable(styles.root),
  });
  expect(gap(value)).toBeCloseTo(0, 8);
});

// Authored character spacing (w:rPr/w:spacing, CT_SignedTwipsMeasure, ECMA-376 Part 1
// §17.3.2.35) keeps the gaps of w:autoSpaceDE and w:autoSpaceDN (CT_OnOff, §§17.3.1.2 and
// 17.3.1.3). A quarter of it joins the gap after its run, or half of it with
// w:balanceSingleByteDoubleByteWidth (CT_OnOff, §17.15.3.3).
const at14 = (text: string, twips: number, extra = '') =>
  run(text, `<w:spacing w:val="${twips}"/>${extra}<w:sz w:val="28"/>`);
function trackedLayout(body: string, { balanced = false, pPr = '', width = 400, mode = 15 } = {}) {
  return layoutSemanticDocument(doc(body, pPr), 0, {
    measurer,
    geometry: geometry(width),
    compatibilityMode: mode,
    styleCascade: {
      ...buildStyleCascadeTable(null),
      typography: {
        strict: false,
        compression: 'doNotCompress',
        before: {},
        after: {},
        ...(balanced ? { balancedWidths: true as const } : {}),
      },
    },
  });
}
/** The room between neighbouring spans, by the source offset where the later span starts. */
function gapsByOffset(value: ReturnType<typeof layout>) {
  const { spans } = line(value);
  return new Map(
    spans.slice(1).map((span, index) => {
      const previous = spans[index]!;
      return [span.range.start, span.box.x - previous.box.x - previous.box.width] as const;
    })
  );
}
const expectGaps = (value: ReturnType<typeof layout>, forward: number, reverse: number) => {
  const gaps = gapsByOffset(value);
  expect(gaps.get(2) ?? 0).toBeCloseTo(forward, 8);
  expect(gaps.get(4) ?? 0).toBeCloseTo(reverse, 8);
  // No other boundary takes a gap.
  for (const [offset, gap] of gaps) if (offset !== 2 && offset !== 4) expect(gap).toBeCloseTo(0, 8);
};

test.each([
  [false, -11, 3.3625],
  [false, 0, 3.5],
  [false, 20, 3.75],
  [true, -11, 3.225],
  [true, 0, 3.5],
  [true, 20, 4],
] as const)(
  'authored character spacing changes both gaps: balanced %p, %p twips',
  (balanced, twips, expected) => {
    for (const [middle, flag] of [
      ['55', 'autoSpaceDN'],
      ['AA', 'autoSpaceDE'],
    ] as const)
      for (const mode of [11, 14, 15])
        for (const body of [
          at14(`竹竹${middle}竹竹`, twips),
          at14('竹竹', twips) + at14(middle, twips) + at14('竹竹', twips),
        ]) {
          for (const pPr of ['', `<w:${flag}/>`])
            expectGaps(trackedLayout(body, { balanced, mode, pPr }), expected, expected);
          const off = `<w:${flag} w:val="0"/>`;
          expectGaps(trackedLayout(body, { balanced, mode, pPr: off }), 0, 0);
        }
  }
);

test('only the run before a boundary changes its gap', () => {
  for (const [balanced, share] of [
    [false, 1 / 4],
    [true, 1 / 2],
  ] as const) {
    const lay = (east: number, latin: number) =>
      trackedLayout(at14('竹竹', east) + at14('55', latin) + at14('竹竹', east), { balanced });
    expectGaps(lay(-11, 0), 3.5 - 0.55 * share, 3.5);
    expectGaps(lay(0, -11), 3.5, 3.5 - 0.55 * share);
    expectGaps(lay(20, -11), 3.5 + share, 3.5 - 0.55 * share);
  }
});

test('Hangul and kana take the same tracked gaps as ideographs', () => {
  for (const text of ['마마55마마', 'かな55かな'])
    expectGaps(trackedLayout(at14(text, 20), { balanced: true }), 4, 4);
});

test('caret and line fit include the tracked gap', () => {
  // Six 14 pt characters of 6 * 14 / 11 pt, 0.75 pt condensing each, and two 3.3125 pt gaps.
  const body = at14('竹竹55竹竹', -15);
  const value = trackedLayout(body);
  expectGaps(value, 3.3125, 3.3125);
  for (const span of line(value).spans) {
    const position = { paragraphId: span.range.paragraphId, offset: span.range.start };
    expect(caretAt(value, position, measurer)!.x).toBeCloseTo(span.box.x, 8);
  }
  const width = (6 * 6 * 14) / 11 - 6 * 0.75 + 2 * 3.3125;
  const linesAt = (available: number, pPr = '') =>
    trackedLayout(body, { width: available, pPr }).pages[0]!.fragments[0]!.lines.length;
  expect(linesAt(width + 0.01)).toBe(1);
  expect(linesAt(width - 1)).toBe(2);
  expect(linesAt(width - 1, '<w:autoSpaceDN w:val="0"/>')).toBe(1);
});

test('condensed text never makes a gap negative', () => {
  expectGaps(trackedLayout(at14('竹竹55竹竹', -600)), 0, 0);
  const style = { ...DEFAULT_RUN_STYLE, fontSizePt: 14 };
  const after = { text: '5', style };
  const policy = resolveCjkTypography([]);
  for (const characterSpacingPt of [-14, -100, NaN, Infinity, -Infinity])
    expect(
      automaticTextGap({ text: '竹', style: { ...style, characterSpacingPt } }, after, policy)
    ).toBe(0);
});

test('spacing that layout generates takes no automatic gap', () => {
  const style = { ...DEFAULT_RUN_STYLE, fontSizePt: 14, characterSpacingPt: 1 };
  const policy = resolveCjkTypography([]);
  const digit = { text: '5', style };
  const price = (before: typeof style) =>
    automaticTextGap({ text: '竹', style: before }, digit, policy, measurer);
  expect(price(style)).toBe(3.75);
  // Balanced tracking doubles the advance; the gap still reads the authored value.
  expect(price(withBalancedTracking(style))).toBe(3.75);
  for (const authored of [
    style,
    { ...style, characterSpacingPt: 0 },
    withBalancedTracking(style),
  ]) {
    expect(price(withLayoutDerivedSpacing(authored, -0.5))).toBe(0);
    expect(price(withLayoutDerivedSpacing({ ...authored }, 3))).toBe(0);
  }
  // A fitted group (w:fitText, CT_FitText, §17.3.2.14) spreads its own characters.
  for (const twips of [0, 20]) {
    const fitted = at14('竹竹55竹竹', twips, '<w:fitText w:val="2000" w:id="1"/>');
    expect(geometryRows(trackedLayout(fitted))).toEqual(
      geometryRows(trackedLayout(fitted, { pPr: '<w:autoSpaceDN w:val="0"/>' }))
    );
  }
});

test('authored spaces and tabs remain source characters without automatic stacking', () => {
  for (const body of [run('1 汉'), run('1') + '<w:r><w:tab/></w:r>' + run('汉')]) {
    expect(geometryRows(layout(body))).toEqual(
      geometryRows(layout(body, '<w:autoSpaceDN w:val="0"/>'))
    );
  }
  // Character spacing on the source space or tab adds no gap beside it either.
  const tracked = at14('竹 5\u3000竹', 20) + '<w:r><w:tab/></w:r>' + at14('5', 20);
  for (const balanced of [false, true])
    expect(geometryRows(trackedLayout(tracked, { balanced }))).toEqual(
      geometryRows(trackedLayout(tracked, { balanced, pPr: '<w:autoSpaceDN w:val="0"/>' }))
    );
});

test('math, projections, fullwidth forms and complex scripts do not acquire automatic gaps', () => {
  const style = { ...DEFAULT_RUN_STYLE, fontSizePt: 11 };
  const east = { text: '汉', style };
  const policy = resolveCjkTypography([]);
  for (const text of ['α', '١', 'א', 'Ａ', '１', '。', '😀'])
    expect(automaticTextGap({ text, style }, east, policy)).toBe(0);
  for (const extra of [{ equation: {} }, { projected: true }, { fieldAtom: {} }, { noteNav: {} }])
    expect(automaticTextGap({ text: '1', style, ...extra }, east, policy)).toBe(0);
  expect(
    automaticTextGap(
      {
        text: '1',
        style: { ...style, shaping: { direction: 'rtl', script: 'Arab', level: 1, baseLevel: 1 } },
      },
      east,
      policy
    )
  ).toBe(0);
});

test('a combining sequence stays one source cluster at a Latin boundary', () => {
  expect(gap(layout(run('a\u0301汉')))).toBeCloseTo(2.75, 8);
  expect(line(layout(run('a\u0301汉'))).spans.map((s) => [s.range.start, s.range.end])).toEqual([
    [0, 2],
    [2, 3],
  ]);
});

test('paint and caret use the published automatic gap without a source space', () => {
  const value = layout(run('1汉'));
  const current = line(value).spans[1]!;
  const caret = caretAt(value, { paragraphId: current.range.paragraphId, offset: 1 }, measurer);
  expect(caret!.x).toBeCloseTo(current.box.x, 8);
  const host = document.createElement('div');
  paintSemanticLayout(host, value, { scale: 1 });
  const painted = [...host.querySelectorAll<HTMLElement>('.docx-line [data-start]')];
  expect(painted.map((s) => s.textContent).join('')).toBe('1汉');
  // The gap paints as letter spacing on the digit, not as a margin on the ideograph.
  expect(painted[1]!.style.marginLeft).toBe('');
  expect(parseFloat(painted[0]!.style.letterSpacing)).toBeCloseTo(2.75, 8);
});

test('layout and paint leave the original OOXML serialization unchanged', () => {
  const source = doc(run('1汉A'));
  const before = serializeOoxmlPart(source);
  const value = layoutSemanticDocument(source, 0, { measurer, geometry: geometry() });
  paintSemanticLayout(document.createElement('div'), value, { scale: 1 });
  expect(serializeOoxmlPart(source)).toEqual(before);
  expect(
    line(value)
      .spans.map((s) => s.text)
      .join('')
  ).toBe('1汉A');
});

test('typography changes invalidate a warm layout without a document edit', () => {
  const source = doc(run('1汉'));
  const session = createLayoutSession();
  const styles = part(
    `<w:styles xmlns:w="${W}"><w:docDefaults><w:pPrDefault><w:pPr><w:autoSpaceDN w:val="0"/></w:pPr></w:pPrDefault></w:docDefaults></w:styles>`,
    '/word/styles.xml'
  );
  const first = layoutSemanticDocument(source, 0, {
    session,
    measurer,
    geometry: geometry(),
    styleCascade: buildStyleCascadeTable(null),
  });
  const second = layoutSemanticDocument(source, 0, {
    session,
    measurer,
    geometry: geometry(),
    styleCascade: buildStyleCascadeTable(styles.root),
  });
  expect(gap(first)).toBeCloseTo(2.75, 8);
  expect(gap(second)).toBeCloseTo(0, 8);
  expect(second.revision).toBe(first.revision);
  expect(second.pages).not.toBe(first.pages);
});

test('justification keeps automatic advances separate from float wrap passages', () => {
  // Three 6pt glyphs plus two 2.75pt fixture gaps need 23.5pt before justification.
  const value = layout(run('汉1汉汉'), '<w:jc w:val="both"/>', 24);
  const first = line(value);
  expect(first.spans.map((s) => s.text).join('')).toBe('汉1汉');
  expect(first.spans.every((s) => s.wrapAdvanceBefore === undefined)).toBe(true);
  expect(value.pages[0]!.contentBox.x).toBe(10);
  expect(first.box.width).toBe(24);
  expect(first.spans.at(-1)!.box.x + first.spans.at(-1)!.box.width - first.box.x).toBeCloseTo(
    24,
    8
  );
  for (const span of first.spans) {
    const caret = caretAt(
      value,
      { paragraphId: span.range.paragraphId, offset: span.range.start },
      measurer
    );
    expect(caret!.x).toBeCloseTo(span.box.x, 8);
  }
});

test('anchor line prediction and placement include the same boundary advances', () => {
  const source = doc(run('1汉2'));
  const paragraph = source.root.children[0]!.children.find((x) => x.kind === 'paragraph')!;
  const pieces = piecesOfParagraph(paragraph);
  const policy = resolveCjkTypography([]);
  const prediction = anchorLineStartsByModelOffset({
    pieces,
    measurer,
    available: 14,
    firstLineOffset: 0,
    anchorStarts: [1, 2],
    equationLayoutOf: () => null,
    typography: policy,
    cjkBreaks: cjkParagraphBreaks(pieces, policy),
  });
  const placed = breakParagraph(paragraph, 'p', 0, 14, measurer, undefined, null);
  expect(placed.map((l) => l.spans.map((s) => s.text).join(''))).toEqual(['1', '汉', '2']);
  expect(prediction.get(1)).toBe(1);
  expect(prediction.get(2)).toBe(2);
});

test('anchor line prediction prices a tracked gap as placement does', () => {
  // Two 6 pt characters with 1 pt of spacing each fit 15 pt only without their 3 pt gap.
  const paragraphOf = (pPr: string) =>
    doc(run('1汉2', '<w:spacing w:val="20"/>'), pPr).root.children[0]!.children.find(
      (x) => x.kind === 'paragraph'
    )!;
  for (const [pPr, starts] of [
    ['', ['1', '汉', '2']],
    ['<w:autoSpaceDN w:val="0"/>', ['1汉', '2']],
  ] as const) {
    const paragraph = paragraphOf(pPr);
    const pieces = piecesOfParagraph(paragraph);
    const policy = { ...resolveCjkTypography([]), ...(pPr ? { autoSpaceDN: false } : {}) };
    const prediction = anchorLineStartsByModelOffset({
      pieces,
      measurer,
      available: 15,
      firstLineOffset: 0,
      anchorStarts: [1, 2],
      equationLayoutOf: () => null,
      typography: policy,
      cjkBreaks: cjkParagraphBreaks(pieces, policy),
    });
    const placed = breakParagraph(paragraph, 'p', 0, 15, measurer, undefined, null);
    expect(placed.map((l) => l.spans.map((s) => s.text).join(''))).toEqual([...starts]);
    expect(prediction.get(1)).toBe(pPr ? 0 : 1);
    expect(prediction.get(2)).toBe(2);
  }
});

test('a reverse advance inside a group uses the drawn font slot face', () => {
  // A hinted pinyin letter draws in the East Asian face, which alone supplies the metric.
  const slotMeasurer = withAuthoredCjkGapMetric(createFixedMeasurer(6, 14), (style) =>
    style.fontFamily === 'SimSun' ? 3 : undefined
  );
  const fonts =
    '<w:rFonts w:ascii="Unrecorded Latin" w:hAnsi="Unrecorded Latin" w:eastAsia="SimSun" w:hint="eastAsia"/>';
  const value = layoutSemanticDocument(doc(run('ā中', fonts + '<w:lang w:eastAsia="zh-CN"/>')), 0, {
    measurer: slotMeasurer,
    geometry: geometry(),
    styleCascade: {
      ...buildStyleCascadeTable(null),
      typography: {
        strict: false,
        compression: 'doNotCompress',
        before: { 'zh-cn': '中' },
        after: {},
      },
    },
  });
  const [letter, ideograph] = line(value).spans;
  expect([letter!.text, ideograph!.text]).toEqual(['ā', '中']);
  expect(ideograph!.box.x - letter!.box.x - letter!.box.width).toBeCloseTo(3, 8);
});

test('a group that cannot break carries to the next line with its advance', () => {
  const value = layoutSemanticDocument(
    doc(run('前文3ヵ月後に', '<w:lang w:eastAsia="ja-JP"/>')),
    0,
    {
      measurer,
      geometry: geometry(20),
      styleCascade: {
        ...buildStyleCascadeTable(null),
        typography: { strict: true, compression: 'doNotCompress', before: {}, after: {} },
      },
    }
  );
  const lines = value.pages[0]!.fragments[0]!.lines;
  expect(lines.map((l) => l.spans.map((s) => s.text).join(''))).toEqual(['前文', '3ヵ', '月後に']);
  const [digit, kana] = lines[1]!.spans;
  expect(kana!.box.x - digit!.box.x - digit!.box.width).toBeCloseTo(2.75, 8);
});

test('line layout draws the advance inside a group that cannot break', () => {
  const cases = [
    {
      text: '甲A乙',
      lang: '<w:lang w:eastAsia="zh-CN"/>',
      typography: {
        strict: false,
        compression: 'doNotCompress' as const,
        before: { 'zh-cn': 'A乙' },
        after: { 'zh-cn': '甲A' },
      },
      spans: ['甲', 'A', '乙'],
      // 6 + 2.75 + 6 + 2.75 + 6 = 23.5 pt.
      narrowWidth: 24,
      narrow: ['甲', 'A', '乙'],
    },
    {
      text: '3ヵ月',
      lang: '<w:lang w:eastAsia="ja-JP"/>',
      typography: { strict: true, compression: 'doNotCompress' as const, before: {}, after: {} },
      spans: ['3', 'ヵ月'],
      // 6 + 2.75 + 6 = 14.75 pt; a narrower line cuts the group (kinsoku-oversized-group).
      narrowWidth: 15,
      narrow: ['3', 'ヵ'],
    },
  ];
  for (const { text, lang, typography, spans, narrowWidth, narrow } of cases) {
    for (const width of [160, narrowWidth]) {
      const value = layoutSemanticDocument(doc(run(text, lang)), 0, {
        measurer,
        geometry: geometry(width),
        styleCascade: { ...buildStyleCascadeTable(null), typography },
      });
      const placed = line(value).spans;
      // The group stays on one line, and every script boundary carries its advance.
      expect(placed.map((span) => span.text)).toEqual(width === narrowWidth ? narrow : spans);
      for (let index = 1; index < placed.length; index += 1) {
        const previous = placed[index - 1]!;
        expect(placed[index]!.box.x - previous.box.x - previous.box.width).toBeCloseTo(2.75, 8);
        const caret = caretAt(
          value,
          { paragraphId: placed[index]!.range.paragraphId, offset: placed[index]!.range.start },
          measurer
        );
        expect(caret!.x).toBeCloseTo(placed[index]!.box.x, 8);
      }
    }
  }
});

/** The horizontal offsets, in px, of the shadow copies that fill a run's automatic gap. */
function gapFill(element: HTMLElement): { offsets: number[]; colour: string } | null {
  const shadow = element.style.boxShadow;
  if (!shadow) return null;
  const copies = shadow.split(/,(?![^(]*\))/).map((copy) => copy.trim());
  const colour = copies[0]!.replace(/^\S+ 0(px)? 0(px)? 0(px)? /, '');
  return { offsets: copies.map((copy) => Number.parseFloat(copy)), colour: colour.toUpperCase() };
}

test('an automatic gap takes the fill of the text before it', () => {
  const yellow = '<w:highlight w:val="yellow"/>';
  const green = '<w:highlight w:val="green"/>';
  const value = layout(run('甲乙', yellow) + run('A9', green) + run('丙'));
  const measured = line(value).spans;
  expect(measured.map((s) => s.text).join('')).toBe('甲乙A9丙');
  const host = document.createElement('div');
  paintSemanticLayout(host, value, { scale: 1 });
  const runs = [...host.querySelectorAll<HTMLElement>('.layout-run')];
  expect(runs.map((s) => s.textContent).join('')).toBe('甲乙A9丙');
  // Both boundaries belong to the run before them, also where the next fill differs.
  const fills = runs.map(gapFill);
  expect(fills[2]).toBeNull();
  for (let i = 0; i < 2; i++) {
    const advance = measured[i + 1]!.box.x - measured[i]!.box.x - measured[i]!.box.width;
    expect(advance).toBeGreaterThan(1);
    // It runs half a pixel on under a next run with a fill, which paints over the overlap,
    // and ends exactly at the gap beside unfilled text.
    expect(fills[i]!.offsets).toHaveLength(1);
    expect(fills[i]!.offsets[0]).toBeCloseTo(advance + (i === 0 ? 0.5 : 0), 6);
    expect(fills[i]!.colour).toBe(runs[i]!.style.backgroundColor.toUpperCase());
  }
  // The fill adds no element, so the runs keep their text nodes and the next run its margin.
  expect(runs.every((r) => r.childElementCount === 0)).toBe(true);
  expect(Number.parseFloat(runs[1]!.style.marginLeft)).toBeCloseTo(
    measured[1]!.box.x - measured[0]!.box.x - measured[0]!.box.width,
    6
  );

  // A Latin run before East Asian text owns that gap too; the East Asian run after it does not.
  paintSemanticLayout(host, layout(run('A') + run('甲', yellow)), { scale: 1 });
  expect([...host.querySelectorAll<HTMLElement>('.layout-run')].map(gapFill)).toEqual([null, null]);
  paintSemanticLayout(host, layout(run('A', yellow) + run('甲'), '<w:autoSpaceDE w:val="0"/>'), {
    scale: 1,
  });
  expect(host.querySelector<HTMLElement>('.layout-run')!.style.boxShadow).toBe('');
});

test('character shading fills the automatic gap like a highlight', () => {
  const host = document.createElement('div');
  const yellow = '<w:shd w:val="clear" w:color="auto" w:fill="FFFF00"/>';
  const cyan = '<w:shd w:val="clear" w:color="auto" w:fill="00FFFF"/>';
  const value = layout(run('甲乙', yellow) + run('A9', cyan) + run('丙'));
  const measured = line(value).spans;
  paintSemanticLayout(host, value, { scale: 2 });
  const runs = [...host.querySelectorAll<HTMLElement>('.layout-run')];
  const fills = runs.map(gapFill);
  expect(fills.map((fill) => fill?.colour ?? null)).toEqual(['#FFFF00', '#00FFFF', null]);
  for (let i = 0; i < 2; i++) {
    const advance = measured[i + 1]!.box.x - measured[i]!.box.x - measured[i]!.box.width;
    expect(fills[i]!.offsets[0]).toBeCloseTo(advance * 2 + (i === 0 ? 0.5 : 0), 6);
  }
  // A run without a fill of its own paints nothing across its gap.
  paintSemanticLayout(host, layout(run('甲乙') + run('A9', cyan)), { scale: 1 });
  expect(host.querySelector<HTMLElement>('.layout-run')!.style.boxShadow).toBe('');
});

test('a gap wider than its run is tiled with no hole', () => {
  // Glyphs narrower than the quarter-em advance. One character would own its gap through
  // letter spacing, so the run holds two.
  const narrow = createFixedMeasurer(1, 14);
  const value = layoutSemanticDocument(
    doc(run('甲乙', '<w:highlight w:val="yellow"/>') + run('A')),
    0,
    {
      measurer: narrow,
      geometry: geometry(),
    }
  );
  const [first, second] = line(value).spans;
  const advance = second!.box.x - first!.box.x - first!.box.width;
  expect(advance).toBeGreaterThan(first!.box.width);
  const host = document.createElement('div');
  paintSemanticLayout(host, value, { scale: 1 });
  const fill = gapFill(host.querySelector<HTMLElement>('.layout-run')!)!;
  // Each copy is one run wide. Together they cover from the run's end to the next run.
  const covered = [...fill.offsets].sort((a, b) => a - b);
  expect(covered[0]).toBeLessThanOrEqual(first!.box.width + 1e-6);
  for (let i = 1; i < covered.length; i++)
    expect(covered[i]! - covered[i - 1]!).toBeLessThanOrEqual(first!.box.width + 1e-6);
  expect(Math.max(...covered)).toBeCloseTo(advance, 6);
});

test('a gap fill runs on only under an opaque next fill', () => {
  const run = (background: string) => {
    const element = document.createElement('span');
    element.style.backgroundColor = background;
    return element;
  };
  const write = (next: HTMLElement) => {
    const painted = run('#ffff00');
    paintAutomaticGapFill(painted, 3, 20, 1)!(next);
    return Number.parseFloat(painted.style.boxShadow);
  };
  expect(write(run('#00ff00'))).toBeCloseTo(3.5, 6);
  expect(write(run('rgb(0, 255, 0)'))).toBeCloseTo(3.5, 6);
  // Beside unfilled text or a translucent revision wash the fill ends at the gap.
  expect(write(run(''))).toBeCloseTo(3, 6);
  expect(write(run('rgba(0, 128, 0, 0.2)'))).toBeCloseTo(3, 6);
  expect(paintAutomaticGapFill(run(''), 3, 20, 1)).toBeNull();
});

test('a line with right-to-left text keeps the automatic advance inside the run box', () => {
  const value = layout(
    run('甲乙', '<w:highlight w:val="yellow"/>') + run('AB') + run('שלום', '<w:rtl/>')
  );
  const [first, second] = line(value).spans;
  expect(first!.style.shaping).toBeDefined();
  // The advance belongs to the run before it, inside its box, so its own fill covers it.
  expect(first!.box.x + first!.box.width).toBeCloseTo(second!.box.x, 6);
  const plain = line(layout(run('甲乙') + run('AB'))).spans[0]!;
  expect(first!.box.width).toBeGreaterThan(plain.box.width + 1);
  const host = document.createElement('div');
  paintSemanticLayout(host, value, { scale: 1 });
  const painted = [...host.querySelectorAll<HTMLElement>('.layout-run')].find(
    (r) => r.textContent === '甲乙'
  )!;
  expect(Number.parseFloat(painted.style.width)).toBeCloseTo(first!.box.width, 6);
  expect(painted.style.boxShadow).toBe('');
});
