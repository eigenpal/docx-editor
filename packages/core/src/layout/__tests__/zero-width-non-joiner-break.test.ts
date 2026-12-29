// A line can end after a zero-width non-joiner (U+200C) between Latin words, numbers, or parts
// of a URL, as after a zero-width space (U+200B). In other scripts it controls shaping only.
//
// ECMA-376 Part 1 defines run text (`w:t`, CT_Text, §17.3.3.31), links (`w:hyperlink`,
// CT_Hyperlink, §17.16.22), and `w:wordWrap` (CT_OnOff, §17.3.1.45), but no break for the
// character. The break is a layout rule.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { serializeOoxmlPart, type OoxmlElement } from '@docx-editor.dev/core/store';
import {
  createFontResourceSnapshot,
  createHarfBuzzTextShaper,
  createShapedMeasurer,
  FontResolutionError,
  HARFBUZZ_SHAPING_LIBRARY,
  harfBuzzFontValidator,
  initializeHarfBuzz,
  sha256FontBytes,
} from '../index.ts';
import { wordBoundaries } from '../cjk-line-break.ts';
import type { FieldAwarePiece } from '../field-pieces.ts';
import { hasNonJoinerBreak, opensAfterNonJoiner } from '../non-joiner-break.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type TextMeasurer } from '../semantic-records.ts';
import { spaceShrinkWordTail } from '../space-shrink-word-tail.ts';
import { paragraphMinimumWidthPt } from '../table-autofit-widths.ts';
import { loadBody } from './float-over-table-harness.ts';

await initializeHarfBuzz();

const ZWNJ = '\u200c';
const ZWSP = '\u200b';

const bytes = new Uint8Array(
  readFileSync(new URL('../../../../fonts/assets/LiberationSans-Regular.ttf', import.meta.url))
);
const request = { family: 'Liberation Sans', weight: 400, style: 'normal' as const };
const fonts = createFontResourceSnapshot({
  epoch: 1,
  maxFontBytes: 2_000_000,
  resources: [{ request, id: request.family, bytes, hash: sha256FontBytes(bytes), faceIndex: 0 }],
  validateFont: harfBuzzFontValidator,
});
const shaped = createShapedMeasurer({
  shaper: createHarfBuzzTextShaper(),
  resolveFont: () => {
    const font = fonts.resolve(request);
    if (font instanceof FontResolutionError) throw font;
    return font;
  },
  fallback: createFixedMeasurer(6, 14),
  shapingLibrary: HARFBUZZ_SHAPING_LIBRARY,
  unicodeDataVersion: '15.1',
});
/** 10 pt for each visible character. */
const fixed: TextMeasurer = {
  measure: (text) => text.replace(/[\u200b-\u200d\u2060\ufeff]/gu, '').length * 10,
  lineMetrics: () => ({ height: 14, baseline: 11 }),
};

const FONT = '<w:rFonts w:ascii="Liberation Sans" w:hAnsi="Liberation Sans"/><w:sz w:val="20"/>';
const run = (text: string, props = FONT) =>
  `<w:r><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const link = (content: string) => `<w:hyperlink w:anchor="target">${content}</w:hyperlink>`;

const body = (runs: string, width: number, pPr = '') =>
  loadBody(
    `<w:p><w:pPr>${pPr}</w:pPr>${runs}</w:p>` +
      `<w:sectPr><w:pgSz w:w="${(width + 50) * 20}" w:h="9000"/>` +
      '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>'
  );

function lines(
  runs: string,
  width: number,
  { pPr = '', measurer = shaped, mode = 15 }: Partial<Options> = {}
): string[] {
  const part = body(runs, width, pPr);
  const layout = layoutSemanticDocument(part, 1, { measurer, compatibilityMode: mode });
  return linesOf(layout).map((line) => line.spans.map((span) => span.text).join(''));
}
interface Options {
  readonly pPr: string;
  readonly measurer: TextMeasurer;
  readonly mode: 11 | 14 | 15;
}

const URL_START = 'www.example.invalid/outline/editor/section/';
const URL_END = 'SampleCommunications.aspx?panel=Forms';
const URL_LINES = [`K009 Field ${URL_START}${ZWNJ}`, `${URL_END} end.`];

describe('a zero-width non-joiner in Latin text', () => {
  test('ends the line inside a URL', () => {
    for (const mode of [11, 14, 15] as const) {
      const url = run(`K009 Field ${URL_START}${ZWNJ}${URL_END} end.`);
      expect(lines(url, 414, { mode })).toEqual(URL_LINES);
    }
  });

  test('ends the line across runs, in a run of its own, and in a link', () => {
    const lead = run('K009 Field ');
    const end = run(' end.');
    const bold = `${FONT}<w:u w:val="single"/>`;
    for (const url of [
      run(`${URL_START}${ZWNJ}${URL_END}`),
      run(`${URL_START}${ZWNJ}`) + run(URL_END, bold),
      run(URL_START) + run(`${ZWNJ}${URL_END}`, bold),
      run(URL_START, bold) + run(ZWNJ) + run(URL_END, bold),
      // The slash is a run too, so the text on the left spans three runs.
      run(URL_START.slice(0, -1)) + run('/', bold) + run(ZWNJ) + run(URL_END),
    ]) {
      expect(lines(lead + url + end, 414)).toEqual(URL_LINES);
      expect(lines(lead + link(url) + end, 414)).toEqual(URL_LINES);
    }
  });

  test('breaks where a zero-width space breaks, at every width', () => {
    const texts = [
      'K012 Field Applications~Community end.',
      'K013 Field Annual/~Conference end.',
      'K014 Field Annual.~Report end.',
      'K015 Field 2025/~2026 end.',
      'K016 Field well-~known caf\u00e9~cre\u0300me~br\u00fbl\u00e9e end.',
      'K017 Field one~~two(~three)~/four?a=~b&amp;c end.',
    ];
    const split = (text: string, mark: string) =>
      text
        .split('~')
        .map((part) => run(part))
        .join(run(mark));
    for (const mode of [11, 14, 15] as const)
      for (const pPr of ['', '<w:wordWrap w:val="0"/>', '<w:jc w:val="both"/>'])
        for (const text of texts)
          for (let width = 40; width <= 260; width += 11) {
            const read = (runs: string) =>
              lines(runs, width, { mode, pPr }).map((line) => line.replace(/[\u200b\u200c]/gu, ''));
            const expected = read(run(text.replaceAll('~', ZWSP)));
            const where = `${text} ${pPr} at ${width} in ${mode}`;
            expect(read(run(text.replaceAll('~', ZWNJ))), where).toEqual(expected);
            expect(read(split(text, ZWNJ)), `${where}, split`).toEqual(expected);
          }
  });

  test('wraps two words at 93 pt', () => {
    const words = run(`K012 Field Applications${ZWNJ}Community end.`);
    expect(lines(words, 93)).toEqual(['K012 Field ', `Applications${ZWNJ}`, 'Community end.']);
  });

  test('ends the line with an East Asian run language', () => {
    const chinese = `${FONT}<w:lang w:eastAsia="zh-CN"/>`;
    const whole = `K009 Field ${URL_START}${ZWNJ}${URL_END} end.`;
    expect(lines(run(whole, chinese), 414)).toEqual(URL_LINES);
    const at = whole.indexOf(ZWNJ);
    expect(
      lines(run(whole.slice(0, at), chinese) + run(ZWNJ) + run(whole.slice(at + 1), chinese), 414)
    ).toEqual(URL_LINES);
  });

  test('sets the AutoFit minimum of a table cell', () => {
    const minimum = (runs: string) =>
      paragraphMinimumWidthPt(
        body(runs, 400)
          .root.children.flatMap((node) => ('children' in node ? node.children : []))
          .find((node): node is OoxmlElement => 'localName' in node && node.localName === 'p')!,
        {
          context: { measurer: fixed, compatibilityMode: 15 },
          view: {
            styleCascade: null,
            displayMode: 'all-markup',
            readNested: () => null,
          },
          tableCellStyle: undefined,
        } as unknown as Parameters<typeof paragraphMinimumWidthPt>[1]
      );
    expect(minimum(run(`abcd${ZWNJ}efg`))).toBe(40);
    expect(minimum(run('abcd') + run(ZWNJ) + run('efg'))).toBe(40);
    expect(minimum(run('abcd\u200defg'))).toBe(70);
  });

  test('does not join the word after it when a justified line shrinks its spaces', () => {
    const pieces = (...texts: string[]): FieldAwarePiece[] => {
      let start = 0;
      return texts.map((text) => {
        const piece = {
          text,
          start,
          end: start + text.length,
          props: [],
          style: DEFAULT_RUN_STYLE,
        };
        start = piece.end;
        return piece;
      });
    };
    expect(spaceShrinkWordTail(pieces('ab', 'cd'), fixed)(0, 2)).toBe(20);
    expect(spaceShrinkWordTail(pieces(`ab${ZWNJ}`, 'cd'), fixed)(0, 3)).toBeUndefined();
    expect(spaceShrinkWordTail(pieces('ab', ZWNJ, 'cd'), fixed)(1, 1)).toBeUndefined();
  });

  test('stays in the text, the model offsets, and the saved XML', () => {
    const part = body(run(`Applications${ZWNJ}Community`), 93);
    const spans = linesOf(layoutSemanticDocument(part, 1, { measurer: shaped })).flatMap(
      (line) => line.spans
    );
    expect(spans.map(({ text, range }) => [text, range.start, range.end])).toEqual([
      [`Applications${ZWNJ}`, 0, 13],
      ['Community', 13, 22],
    ]);
    expect(serializeOoxmlPart(part)).toContain(`Applications${ZWNJ}Community`);
  });
});

describe('text where no line ends after the character', () => {
  test('Arabic, Persian, Indic, and mixed-script words keep their shaping control', () => {
    for (const text of [
      `\u0645\u06cc${ZWNJ}\u062e\u0648\u0627\u0647\u0645`,
      `\u0915\u094d${ZWNJ}\u0937`,
      `\u0995\u09cd${ZWNJ}\u09b7`,
      `abc${ZWNJ}\u0647\u0627`,
      `\u0645\u062a\u0646${ZWNJ}abc`,
      `\u0645\u062a\u0646/${ZWNJ}abc`,
      `2025${ZWNJ}\u0627\u0645`,
      `abc/${ZWNJ}/\u0647\u0627`,
      // The vowel mark belongs to the Arabic letter before it.
      `\u0645\u064e${ZWNJ}abc`,
      `\u7532${ZWNJ}abc`,
    ]) {
      expect(hasNonJoinerBreak(text), text).toBe(false);
      expect(wordBoundaries(text, false), text).toEqual([text.length]);
    }
  });

  test('a Persian word moves whole, in one run and across runs', () => {
    const word = `\u0645\u06cc${ZWNJ}\u062e\u0648\u0627\u0647\u0645`;
    const options = { measurer: fixed };
    // Runs of one format join, so the word stays one shaped sequence.
    expect(lines(run(`abcd ${word}`), 80, options)).toEqual(['abcd ', word]);
    expect(lines(run('abcd ') + run(word.slice(0, 3)) + run(word.slice(3)), 80, options)).toEqual([
      'abcd ',
      word,
    ]);
  });

  test('a zero-width joiner, a word joiner, a byte order mark, and a soft hyphen', () => {
    for (const mark of ['\u200d', '\u2060', '\ufeff'])
      for (const runs of [run(`abcd efgh${mark}ijkl`), run('abcd efgh') + run(mark) + run('ijkl')])
        expect(lines(runs, 100, { measurer: fixed })).toEqual(['abcd ', `efgh${mark}ijkl`]);
    expect(hasNonJoinerBreak(`ab\u00ad${ZWNJ}cd`)).toBe(false);
    expect(hasNonJoinerBreak(`ab\u200d${ZWNJ}cd`)).toBe(false);
  });

  test('the text edges, spaces, and symbols without a word on both sides', () => {
    for (const text of [
      ZWNJ,
      `${ZWNJ}ab`,
      `ab${ZWNJ}`,
      `ab ${ZWNJ}cd`,
      `ab${ZWNJ} cd`,
      `(${ZWNJ}ab`,
    ])
      expect(hasNonJoinerBreak(text), JSON.stringify(text)).toBe(false);
  });

  test('looks for a word within a fixed distance', () => {
    expect(opensAfterNonJoiner(`a${'/'.repeat(15)}${ZWNJ}b`, 17)).toBe(true);
    expect(opensAfterNonJoiner(`a${'/'.repeat(16)}${ZWNJ}b`, 18)).toBe(false);
    // Only the last of several characters breaks.
    expect(wordBoundaries(`ab${ZWNJ}${ZWNJ}cd`, true)).toEqual([4, 6]);
  });
});
