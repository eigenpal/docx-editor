// An empty section mark (w:sectPr, CT_SectPr, ECMA-376 Part 1 §17.6.18) after a text frame
// (w:framePr, CT_FramePr, §17.3.1.11) with w:vAnchor="page", before a section of w:type
// continuous (CT_SectType, §17.6.22). All text and dimensions are synthetic.
//
// The top margin is 72pt, and layout uses page-content coordinates. Two 12pt labels take y 0 to
// 24. The frame holds eight 12pt lines. `w:y="2380"` puts it at 47 to 143, and `w:y="1960"` at
// 26 to 122. The frame's wrap band can start a fraction of a point higher, so positions compare
// to half a point.

import { describe, expect, test } from 'bun:test';
import { applyTreeOp, readOoxmlPart, type OoxmlPart } from '../../store/index.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import type { ParagraphFragmentRecord } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 10);
type Options = NonNullable<Parameters<typeof layoutSemanticDocument>[2]>;
type Layout = ReturnType<typeof layoutSemanticDocument>;

const paragraph = (text: string, properties = '', height = 12) =>
  `<w:p><w:pPr>${properties}<w:spacing w:before="0" w:after="0" w:line="${height * 20}" w:lineRule="exact"/></w:pPr>` +
  (text === '' ? '' : `<w:r><w:t>${text}</w:t></w:r>`) +
  '</w:p>';

/** A frame as wide as the text column, because it has no `w:w`. */
const framePr = (y = 2380, anchor = 'page', extra = '') =>
  `<w:framePr w:hSpace="180" w:wrap="around" w:vAnchor="${anchor}" w:hAnchor="margin" w:y="${y}" ${extra}/>`;

const framed = (properties: string, count = 8, name = 'Frame') =>
  Array.from({ length: count }, (_, index) => paragraph(`${name}${index}`, properties)).join('');

/** The section mark. `height` is its exact line height in points. */
const mark = (height: number, text = '', bottomMargin = 1440) =>
  `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="${height * 20}" w:lineRule="exact"/>` +
  `<w:sectPr>${geometry(bottomMargin)}</w:sectPr></w:pPr>` +
  (text === '' ? '' : `<w:r><w:t>${text}</w:t></w:r>`) +
  '</w:p>';

const geometry = (bottomMargin: number) =>
  `<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="${bottomMargin}" w:left="1440" w:right="1440"/>`;

function load(frames: string, sectionMark: string, following = 1, bottomMargin = 1440): OoxmlPart {
  const labels = paragraph('Label0') + paragraph('Label1');
  const next = Array.from({ length: following }, (_, index) => paragraph(`Next${index}`)).join('');
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${labels}${frames}${sectionMark}${next}` +
      `<w:sectPr><w:type w:val="continuous"/>${geometry(bottomMargin)}</w:sectPr></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.part;
}

const lay = (part: OoxmlPart, compatibilityMode?: number, options: Options = {}, revision = 0) =>
  layoutSemanticDocument(part, revision, {
    measurer,
    ...(compatibilityMode === undefined ? {} : { compatibilityMode }),
    ...options,
  });

const paragraphs = (layout: Layout) =>
  layout.pages
    .flatMap((page) => page.fragments)
    .filter((block): block is ParagraphFragmentRecord => block.kind === 'paragraph');

const textOf = (fragment: ParagraphFragmentRecord) =>
  fragment.lines.flatMap((line) => line.spans.map((span) => span.text)).join('');

function lineOf(layout: Layout, text: string) {
  const found = paragraphs(layout).filter((fragment) => textOf(fragment) === text);
  expect(found).toHaveLength(1);
  return found[0]!.lines[0]!;
}

const topOf = (layout: Layout, text: string) => lineOf(layout, text).box.y;

describe('mode 15', () => {
  for (const [height, y, expected] of [
    // The mark ends above the frame, and the next line also fits there.
    [6, 2380, 30],
    // The mark, or the line after it, reaches the frame. The next section starts below it.
    [12, 2380, 143],
    [18, 2380, 143],
    [30, 2380, 143],
    [12, 1960, 122],
  ] as const) {
    test(`a ${height}pt mark above a frame at ${y / 20}pt puts the next section at ${expected}pt`, () => {
      const layout = lay(load(framed(framePr(y)), mark(height)), 15);
      expect(layout.pages).toHaveLength(1);
      expect(topOf(layout, 'Next0')).toBeCloseTo(expected, 0);
    });
  }

  test('the mark keeps its line above its own frame', () => {
    const layout = lay(load(framed(framePr()), mark(30)), 15);
    const empty = paragraphs(layout).filter(
      (fragment) => fragment.outOfFlow !== true && textOf(fragment) === ''
    );
    expect(empty).toHaveLength(1);
    expect(empty[0]!.lines[0]!.box.y).toBeCloseTo(24, 6);
    expect(empty[0]!.lines[0]!.box.height).toBeCloseTo(30, 6);
  });
});

describe('mode 14', () => {
  for (const width of ['', 'w:w="2000"']) {
    for (const height of [6, 12, 18, 30]) {
      test(`a ${height}pt mark takes no room after a ${width ? 'narrow' : 'full-width'} frame`, () => {
        const layout = lay(load(framed(framePr(2380, 'page', width)), mark(height)), 14);
        expect(layout.pages).toHaveLength(1);
        expect(topOf(layout, 'Next0')).toBeCloseTo(24, 0);
      });
    }
  }

  test('the next section starts below a frame that its first line reaches', () => {
    const layout = lay(load(framed(framePr(1960)), mark(12)), 14);
    expect(topOf(layout, 'Next0')).toBeCloseTo(122, 0);
  });
});

test('the mark does not add a page when only the next section fits below the frame', () => {
  // The text area is 160pt high: 17pt below the frame. A 30pt mark does not fit there.
  const bottomMargin = 11200;
  const part = load(framed(framePr()), mark(30, '', bottomMargin), 1, bottomMargin);
  for (const mode of [14, 15]) expect(lay(part, mode).pages).toHaveLength(1);
});

test('the next section still wraps beside a narrow frame', () => {
  const part = load(framed(framePr(2380, 'page', 'w:w="2000"')), mark(12), 12);
  for (const [mode, beside] of [
    [14, 'Next1'],
    [15, 'Next0'],
  ] as const) {
    const layout = lay(part, mode);
    expect(layout.pages).toHaveLength(1);
    expect(lineOf(layout, beside).box.y).toBeCloseTo(36, 0);
    expect(lineOf(layout, beside).contentX).toBeGreaterThanOrEqual(100);
    // Below the frame, lines start at the margin again.
    expect(lineOf(layout, 'Next10').box.y).toBeGreaterThanOrEqual(143);
    expect(lineOf(layout, 'Next10').contentX).toBeCloseTo(0, 6);
  }
});

describe('the ordinary behavior stays', () => {
  // A 30pt mark that wraps goes below the frame, to 143, and the next section follows at 173.
  test('for a mark that holds text', () => {
    for (const mode of [14, 15]) {
      const tall = lay(load(framed(framePr()), mark(30, 'Mark')), mode);
      expect(topOf(tall, 'Mark')).toBeCloseTo(143, 0);
      expect(topOf(tall, 'Next0')).toBeCloseTo(173, 0);
      // The text keeps its line above the frame where it fits, in mode 14 also.
      const short = lay(load(framed(framePr()), mark(6, 'Mark')), mode);
      expect(topOf(short, 'Next0')).toBeCloseTo(30, 0);
    }
  });

  test('for a margin-anchored frame', () => {
    const part = load(framed(framePr(940, 'margin')), mark(30));
    for (const mode of [14, 15]) expect(topOf(lay(part, mode), 'Next0')).toBeCloseTo(173, 0);
  });

  test('for a text-anchored frame', () => {
    const part = load(framed(framePr(460, 'text')), mark(12));
    const unspecified = topOf(lay(part), 'Next0');
    expect(unspecified).toBeGreaterThan(24.5);
    expect(topOf(lay(part, 14), 'Next0')).toBe(unspecified);
  });

  test('for two different frames before the mark', () => {
    // Four lines at 47 to 95, then four lines at 95 to 143.
    const part = load(framed(framePr(), 4) + framed(framePr(3340), 4, 'Second'), mark(30));
    for (const mode of [14, 15]) expect(topOf(lay(part, mode), 'Next0')).toBeCloseTo(173, 0);
  });

  test('for unspecified and other earlier compatibility modes', () => {
    const part = load(framed(framePr()), mark(30));
    for (const mode of [undefined, 11, 12, 13]) {
      expect(topOf(lay(part, mode), 'Next0')).toBeCloseTo(173, 0);
    }
  });
});

test('mark and frame edits agree between incremental and cold layout', () => {
  for (const mode of [14, 15]) {
    const session = createLayoutSession();
    const cache = createParagraphLayoutCache();
    let revision = 0;
    const check = (part: OoxmlPart) => {
      const warm = lay(part, mode, { session, cache }, revision);
      expect(warm.pages).toEqual(lay(part, mode, {}, revision).pages);
      revision += 1;
      return topOf(warm, 'Next0');
    };
    for (const [height, y] of [
      [30, 2380],
      [6, 2380],
      [12, 1960],
    ] as const) {
      check(load(framed(framePr(y)), mark(height)));
    }

    // Text on the mark returns it to the ordinary flow, below the frame.
    const part = load(framed(framePr()), mark(30));
    const before = check(part);
    expect(before).toBeCloseTo(mode === 14 ? 24 : 143, 0);
    const sectionMark = paragraphs(lay(part, 15)).find(
      (fragment) => fragment.outOfFlow !== true && textOf(fragment) === ''
    )!;
    const typed = applyTreeOp(part, {
      op: 'insertText',
      paragraphId: sectionMark.paragraphId,
      offset: 0,
      text: 'Mark',
    });
    if (!typed.ok) throw new Error(typed.reason);
    expect(check(typed.part)).toBeCloseTo(173, 0);
    expect(check(part)).toBe(before);
  }
});
