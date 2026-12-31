// Repeated w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) share one frozen span list between their
// broken lines. A body line that shares its span list with a kept placement, and equals it in
// every value alignment reads, copies the kept aligned spans instead of aligning again. The
// tests pin that a copy equals a full placement for each alignment (w:jc, CT_Jc, §17.3.1.13,
// ST_Jc §17.18.44), right-to-left layout (w:bidi, CT_OnOff, §17.3.1.6, and w:rtl, CT_OnOff,
// §17.3.2.30), tabs (w:tabs, CT_Tabs, §17.3.1.38, w:tab, CT_TabStop, §17.3.1.37, and the
// w:tab character, CT_Empty, §17.3.3.32), tracked changes (w:ins and w:del, CT_RunTrackChange,
// §17.13.5.18 and §17.13.5.14), nested runs in a w:hyperlink (CT_Hyperlink, §17.16.22) and a
// w:sdt (CT_SdtRun, §17.5.2.31), and long paragraphs, also after an edit.
import { afterEach, describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  bodyLinePlacementTestRecorder,
  placeBodyLine,
  type BodyLinePlacement,
} from '../body-line-placement.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { createSessionBreakCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import { setLineHangingPunctuationAdvance } from '../line-hanging-punctuation.ts';
import { frozenLine, type PendingLine } from '../pending-line.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import { shareSpanList } from '../shared-span-lists.ts';
import { layoutSemanticDocument, type PageGeometry } from '../index.ts';
import type { LineRecord, SemanticLayout, StyleSpanRecord } from '../semantic-records.ts';

let recorder: ReturnType<typeof bodyLinePlacementTestRecorder> | null = null;
afterEach(() => {
  recorder?.dispose();
  recorder = null;
});
const record = (disabled = false) => (recorder = bodyLinePlacementTestRecorder(disabled));

function withoutReuse<T>(run: () => T): T {
  const own = bodyLinePlacementTestRecorder(true);
  try {
    return run();
  } finally {
    own.dispose();
  }
}

describe('a line that shares its spans with a kept placement', () => {
  const measurer = createFixedMeasurer();
  const span = (text: string, start: number, x: number): StyleSpanRecord => ({
    range: { paragraphId: 'p1', start, end: start + text.length },
    text,
    props: [],
    style: DEFAULT_RUN_STYLE,
    box: { x, y: 0, width: measurer.measure(text, DEFAULT_RUN_STYLE), height: 14 },
  });
  const pending = (): PendingLine => ({
    spans: [span('aa ', 0, 0), span('bb ', 3, 18), span('cc', 6, 36)],
    drawings: [],
    start: 0,
    end: 8,
    width: 48,
    height: 14,
    baseline: 11,
    leading: 0,
    trailingSpacing: 0,
  });
  /** A line of another paragraph that a repeated break gave the same span list. */
  const twin = (line: PendingLine, change: Partial<PendingLine> = {}): PendingLine => {
    shareSpanList(line);
    return Object.freeze({ ...line, ...change });
  };
  const both = [{ localName: 'jc', attributes: { val: 'both' } }];
  const placement = (
    pendingLine: PendingLine,
    change: Partial<BodyLinePlacement> = {}
  ): BodyLinePlacement => ({
    pendingLine,
    paragraphId: 'p1',
    lineIndex: 0,
    isLastLine: false,
    y: 100,
    columnX: 72,
    indentLeft: 0,
    available: 200,
    rtl: false,
    alignment: 'both',
    props: both,
    styleCascade: undefined,
    measurer,
    spaceBefore: 0,
    spaceAfter: 0,
    clipDrawing: (drawing) => drawing,
    ...change,
  });
  const plain = (input: BodyLinePlacement): LineRecord =>
    withoutReuse(() => placeBodyLine(input).record);
  const other = { paragraphId: 'p2', lineIndex: 4, y: 300 } as const;

  test('copies the kept alignment with its own paragraph, line index and top', () => {
    const line = frozenLine(pending());
    const copy = twin(line);
    const counts = record();
    const first = placeBodyLine(placement(line));
    // Another paragraph has its own properties, equal in value.
    const props = [...both];
    const second = placeBodyLine(placement(copy, { ...other, props }));
    expect(counts.placed).toBe(1);
    expect(counts.copied).toBe(1);
    expect(second.record).toEqual(plain(placement(copy, other)));
    expect(second.alignOffset).toBe(first.alignOffset);
    expect(second.record.spans.every((placed) => placed.range.paragraphId === 'p2')).toBe(true);
    expect(second.record.spans.every((placed) => placed.box.y === 300)).toBe(true);
    // The justified line stretched, so the copy carries a real alignment.
    expect(second.record.spans[2]!.box.x).toBeGreaterThan(72 + 36);
    // Each record owns its spans and boxes, and both stay frozen.
    for (const [index, placed] of second.record.spans.entries()) {
      expect(placed).not.toBe(first.record.spans[index]);
      expect(placed.box).not.toBe(first.record.spans[index]!.box);
      expect(Object.isFrozen(placed) && Object.isFrozen(placed.box)).toBe(true);
    }
    expect(Object.isFrozen(second.record)).toBe(true);
    expect(first.record.spans.every((placed) => placed.range.paragraphId === 'p1')).toBe(true);
    expect(first.record.box.y).toBe(100);
    // The copy is kept as its own line's placement.
    expect(placeBodyLine(placement(copy, { ...other, props })).record).toBe(second.record);
    expect(counts.reused).toBe(1);
  });

  for (const [name, change] of [
    ['line width', { available: 260 }],
    ['alignment', { alignment: 'center' }],
    ['last line', { isLastLine: true }],
    ['column', { columnX: 90 }],
    ['indent', { indentLeft: 36 }],
    ['paragraph direction', { rtl: true }],
    ['distribution', { props: [{ localName: 'jc', attributes: { val: 'distribute' } }] }],
    ['measurer', { measurer: createFixedMeasurer(7) }],
    ['style cascade', { styleCascade: {} as BodyLinePlacement['styleCascade'] }],
  ] as const satisfies readonly (readonly [string, Partial<BodyLinePlacement>])[]) {
    test(`a different ${name} aligns the line in full`, () => {
      const line = frozenLine(pending());
      const copy = twin(line);
      const counts = record();
      placeBodyLine(placement(line));
      const placed = placeBodyLine(placement(copy, { ...other, ...change }));
      expect(counts.placed).toBe(2);
      expect(counts.copied).toBe(0);
      expect(placed.record).toEqual(plain(placement(copy, { ...other, ...change })));
    });
  }

  for (const [name, change] of [
    ['first-line offset', { firstLineOffset: 18 }],
    ['used width', { width: 40 }],
    ['float passage', { wrapSegment: { start: 30, end: 180 } }],
    ['space shrink', { spaceShrink: true }],
    ['closing break', { manualBreakAfter: true }],
    ['page break', { pageBreakAfter: true }],
    ['space compression', { compressesSpaces: 'quarterEm' }],
    ['proportional stretch', { proportionalStretch: true }],
  ] as const satisfies readonly (readonly [string, Partial<PendingLine>])[]) {
    test(`a line with another ${name} aligns in full`, () => {
      const line = frozenLine(pending());
      const copy = twin(line, change);
      const counts = record();
      placeBodyLine(placement(line));
      const placed = placeBodyLine(placement(copy, other));
      expect(counts.placed).toBe(2);
      expect(counts.copied).toBe(0);
      expect(placed.record).toEqual(plain(placement(copy, other)));
    });
  }

  test('a line whose final mark hangs differently aligns in full', () => {
    const line = frozenLine(pending());
    const copy = twin(line);
    setLineHangingPunctuationAdvance(copy, 6);
    const counts = record();
    placeBodyLine(placement(line));
    const placed = placeBodyLine(placement(copy, other));
    expect(counts.placed).toBe(2);
    expect(counts.copied).toBe(0);
    expect(placed.record).toEqual(plain(placement(copy, other)));
  });

  test('a right-to-left line with a first-line offset copies a full placement exactly', () => {
    const line = frozenLine({ ...pending(), firstLineOffset: 18 });
    const copy = twin(line);
    const rtl = { rtl: true, alignment: 'right' } as const;
    const counts = record();
    placeBodyLine(placement(line, rtl));
    const placed = placeBodyLine(placement(copy, { ...rtl, ...other }));
    expect(counts.copied).toBe(1);
    expect(placed.record).toEqual(plain(placement(copy, { ...rtl, ...other })));
  });

  test('a copy of a line placed before any copy shared its spans copies that placement', () => {
    const line = frozenLine(pending());
    const counts = record();
    const first = placeBodyLine(placement(line));
    const copy = twin(line);
    const placed = placeBodyLine(placement(copy, other));
    expect(counts.placed).toBe(1);
    expect(counts.copied).toBe(1);
    expect(placed.alignOffset).toBe(first.alignOffset);
    expect(placed.record).toEqual(plain(placement(copy, other)));
    // A copy whose final mark hangs differently, or with a field of its own, aligns in full.
    const hanging = twin(line);
    setLineHangingPunctuationAdvance(hanging, 6);
    const narrower = twin(line, { width: 40 });
    for (const own of [hanging, narrower]) {
      const full = placeBodyLine(placement(own, other));
      expect(full.record).toEqual(plain(placement(own, other)));
    }
    expect(counts.placed).toBe(3);
    expect(counts.copied).toBe(1);
  });

  test('a span list that no repeated break shares keeps no alignment for other lines', () => {
    const line = frozenLine(pending());
    // Equal in every field, but no repeated break recorded the span list as shared.
    const copy = Object.freeze({ ...line });
    const counts = record();
    placeBodyLine(placement(line));
    const placed = placeBodyLine(placement(copy, other));
    expect(counts.placed).toBe(2);
    expect(counts.copied).toBe(0);
    expect(placed.record).toEqual(plain(placement(copy, other)));
    // The same line under another paragraph still copies its own kept placement.
    const own = placeBodyLine(placement(line, other));
    expect(counts.copied).toBe(1);
    expect(own.record).toEqual(plain(placement(line, other)));
  });

  test('a line that is not frozen never copies or is copied', () => {
    const line = frozenLine(pending());
    const open = { ...line };
    const counts = record();
    placeBodyLine(placement(open));
    placeBodyLine(placement(line, other));
    placeBodyLine(placement(open, other));
    expect(counts.copied).toBe(0);
    expect(counts.placed).toBe(3);
  });
});

describe('repeated paragraphs in a document', () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const measurer = createFixedMeasurer(6, 14);
  const GEOMETRY: PageGeometry = {
    width: 600,
    height: 800,
    margin: { top: 20, right: 20, bottom: 20, left: 20 },
  };
  const load = (body: string): OoxmlPart => {
    const result = readOoxmlPart(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`,
      { name: '/word/document.xml', contentType: 'app/xml' }
    );
    if (!result.ok) throw new Error(result.reason);
    return result.part;
  };
  const WORDS = ['service', 'level', 'credit', 'notice', 'period', 'report', 'measure', 'window'];
  const clause = (length: number, seed = 0): string => {
    let text = '';
    for (let i = seed; text.length < length; i++) text += WORDS[i % WORDS.length] + ' ';
    return text.slice(0, length);
  };
  const run = (text: string, rPr = '') =>
    `<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const paragraph = (content: string, pPr: string) => `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>`;
  const author = (id: number) => `w:id="${id}" w:author="Reviewer" w:date="2020-01-01T00:00:00Z"`;
  const HEBREW = 'שלום עולם ומה שלומך היום ';

  // Whether repeated breaks of the content share their spans, so that their lines copy. Only
  // plain runs share a break. A tracked copy carries its own records, so it holds spans of its
  // own. Content that does not copy still must give the same pages.
  const CONTENT: readonly (readonly [string, boolean, (n: number) => string])[] = [
    ['plain', true, () => run(clause(260))],
    [
      'formatted runs',
      true,
      () =>
        run(clause(90)) +
        run(clause(40, 2), '<w:b/>') +
        run(clause(60, 3), '<w:i/><w:sz w:val="28"/>') +
        run(clause(80, 5)),
    ],
    [
      'tabs',
      false,
      () =>
        `<w:r><w:t xml:space="preserve">Item</w:t><w:tab/><w:t xml:space="preserve">${clause(30)}</w:t><w:tab/><w:t>12.50</w:t></w:r>` +
        run(clause(160, 4)),
    ],
    [
      'a hyperlink and a content control',
      false,
      () =>
        run(clause(70)) +
        `<w:hyperlink w:anchor="target">${run(clause(30, 1))}${run(clause(20, 2), '<w:b/>')}</w:hyperlink>` +
        `<w:sdt><w:sdtPr><w:id w:val="7"/></w:sdtPr><w:sdtContent>${run(clause(40, 3))}</w:sdtContent></w:sdt>` +
        run(clause(90, 4)),
    ],
    [
      'tracked changes',
      false,
      (n) =>
        run(clause(160)) +
        `<w:del ${author(n * 2)}><w:r><w:delText xml:space="preserve">three times</w:delText></w:r></w:del>` +
        `<w:ins ${author(n * 2 + 1)}>${run('four times')}</w:ins>` +
        run(clause(120, 3)),
    ],
    [
      'mixed direction',
      false,
      () => run(clause(80)) + run(HEBREW.repeat(4), '<w:rtl/>') + run(clause(60, 2)),
    ],
    ['a long paragraph', true, () => run(clause(2600))],
  ];

  const PROPERTIES = [
    '<w:jc w:val="both"/>',
    '<w:jc w:val="left"/>',
    '<w:jc w:val="center"/>',
    '<w:jc w:val="right"/>',
    '<w:jc w:val="distribute"/>',
    '<w:ind w:left="720" w:firstLine="360"/><w:jc w:val="both"/>',
    '<w:tabs><w:tab w:val="center" w:pos="4320"/><w:tab w:val="decimal" w:pos="8000"/></w:tabs><w:jc w:val="both"/>',
    '<w:bidi/><w:jc w:val="both"/>',
    '<w:bidi/><w:jc w:val="right"/>',
  ];

  const body = (content: (n: number) => string): string => {
    let xml = '';
    let n = 1;
    for (const pPr of PROPERTIES) for (let i = 0; i < 4; i++) xml += paragraph(content(n++), pPr);
    return xml;
  };

  type Cache = ReturnType<typeof createSessionBreakCache<never>>;
  const lay = (part: OoxmlPart, revision: number, cache?: Cache): SemanticLayout =>
    layoutSemanticDocument(part, revision, {
      measurer,
      geometry: GEOMETRY,
      ...(cache ? { cache, session: createLayoutSession(), producer: 'alignment-copy-test' } : {}),
    });

  for (const [name, copies, content] of CONTENT) {
    test(`${name}: copies give the same pages as full placements, also after an edit`, () => {
      const part = load(body(content));
      const expected = withoutReuse(() => lay(part, 0));
      const cache = createSessionBreakCache<never>();
      const counts = record();
      const reused = lay(part, 0, cache);
      expect(reused.pages).toEqual(expected.pages);
      if (copies) expect(counts.copied).toBeGreaterThan(counts.placed / 2);

      // An edit in one repeated paragraph: the others still copy, and every page is the same
      // as a full placement.
      const edited = load(
        body((n) => (n === 6 ? run('Inserted words. ') + content(n) : content(n)))
      );
      const after = lay(edited, 1, cache);
      expect(after.pages).toEqual(withoutReuse(() => lay(edited, 1)).pages);
    });
  }
});
