// A leader after a space can open a line, also when its first two characters are in separate
// runs (`w:r`, CT_R, ECMA-376 Part 1 §17.3.2.25) or text elements (`w:t`, CT_Text, §17.3.3.31).
// ECMA-376 defines no line break for these characters, so the break is a layout rule. The lines
// and the AutoFit minimum (`w:tblLayout`, CT_TblLayoutType, §17.4.52) ignore the run boundaries.

import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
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
import type { FieldAwarePiece } from '../field-pieces.ts';
import { paragraphWordCuts } from '../paragraph-word-cuts.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type TextMeasurer } from '../semantic-records.ts';
import { spaceShrinkWordTail } from '../space-shrink-word-tail.ts';
import { paragraphMinimumWidthPt } from '../table-autofit-widths.ts';
import { loadBody } from './float-over-table-harness.ts';

await initializeHarfBuzz();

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
/** 10 pt for each character. */
const fixed = createFixedMeasurer(10, 14);

const FONT = '<w:rFonts w:ascii="Liberation Sans" w:hAnsi="Liberation Sans"/><w:sz w:val="22"/>';
const JUSTIFIED = '<w:jc w:val="both"/>';
const text = (value: string) => `<w:t xml:space="preserve">${value}</w:t>`;
const run = (value: string, props = FONT) => `<w:r><w:rPr>${props}</w:rPr>${text(value)}</w:r>`;
/** One paragraph; each `|` starts a new run. */
const runs = (value: string, props?: string) =>
  value
    .split('|')
    .map((part) => run(part, props))
    .join('');

const body = (content: string, width: number, pPr = '') =>
  loadBody(
    `<w:p><w:pPr>${pPr}</w:pPr>${content}</w:p>` +
      `<w:sectPr><w:pgSz w:w="${(width + 50) * 20}" w:h="9000"/>` +
      '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr>'
  );

function lines(
  content: string,
  width: number,
  { measurer = fixed, pPr = '', mode = 15 }: LineOptions = {}
): string[] {
  const layout = layoutSemanticDocument(body(content, width, pPr), 1, {
    measurer,
    compatibilityMode: mode,
  });
  return linesOf(layout).map((line) => line.spans.map((span) => span.text).join(''));
}
interface LineOptions {
  readonly measurer?: TextMeasurer;
  readonly pPr?: string;
  readonly mode?: number;
}

const minimum = (content: string) =>
  paragraphMinimumWidthPt(
    body(content, 400).root.children[0]!.children.find(
      (child) => child.kind === 'paragraph'
    ) as OoxmlElement,
    {
      context: { measurer: fixed },
      view: {
        styleCascade: undefined,
        displayMode: 'all-markup',
        authorFilter: undefined,
        readNested: () => null,
      },
      tableCellStyle: undefined,
    }
  );

const DOTS = '…'.repeat(14);

describe('a leader split across runs', () => {
  test.each([
    ['one run', runs(`A000 Alpha Line .${DOTS}.`)],
    ['a period in its own run', runs(`A000 Alpha Line |.|${DOTS}.`)],
    ['a period that ends the label run', runs(`A000 Alpha Line .|${DOTS}.`)],
    ['a space in its own run', runs(`A000 Alpha Line| |.|${DOTS}|.`)],
    [
      'separate text elements in one run',
      `<w:r><w:rPr>${FONT}</w:rPr>${text('A000 Alpha Line ')}${text('.')}${text(`${DOTS}.`)}</w:r>`,
    ],
  ])('opens the next line of a justified paragraph: %s', (_name, content) => {
    const options = { measurer: shaped, pPr: JUSTIFIED };
    expect(lines(content, 174, options)).toEqual(['A000 Alpha Line ', `.${DOTS}.`]);
  });

  test('takes the lines and the minimum width of the unsplit text', () => {
    for (const leader of ['.|…', '.|.', '.|...', ':|……', ':|....', ',|,,', '.||…', '.|…|.']) {
      const joined = leader.replaceAll('|', '');
      for (const split of [`Alpha Line |${leader}`, `Alpha Line ${leader}`]) {
        for (const pPr of ['', JUSTIFIED])
          expect(lines(runs(split), 115, { pPr })).toEqual(['Alpha Line ', joined]);
        expect(minimum(runs(split))).toBe(minimum(runs(`Alpha Line ${joined}`)));
      }
    }
  });

  test('lets a justified line shrink its spaces to hold the word before the leader', () => {
    const label = 'A000 Alpha Beta Gamma Line ';
    const options = { measurer: shaped, pPr: JUSTIFIED };
    // Mode 15 shrinks the spaces at 147 pt. The leader does not add to the width of the word.
    for (const split of [`|.|${DOTS}.`, `.|${DOTS}.`, `.${DOTS}.`])
      expect(lines(runs(label + split), 147, options)[0]).toBe(label);
    for (const mode of [12, 14, 15])
      for (let width = 140; width <= 154; width += 1) {
        const whole = lines(runs(`${label}.${DOTS}.`), width, { ...options, mode });
        const split = lines(runs(`${label}|.|${DOTS}.`), width, { ...options, mode });
        expect([mode, width, split]).toEqual([mode, width, whole]);
      }
  });

  test('takes the same break with an East Asian run language', () => {
    const props = '<w:lang w:eastAsia="ja-JP"/>';
    const whole = lines(runs('Alpha Line .………', props), 115);
    for (const split of ['Alpha Line |.|………', 'Alpha Line .|………'])
      expect(lines(runs(split, props), 115)).toEqual(whole);
  });

  test('follows a field result that ends in a space', () => {
    const field = `<w:fldSimple w:instr=" QUOTE x ">${run('Line ')}</w:fldSimple>`;
    for (const split of ['.………', '.|………']) {
      expect(lines(run('Alpha ') + field + runs(split), 115)).toEqual(['Alpha Line ', '.………']);
      expect(minimum(run('Alpha ') + field + runs(split))).toBe(50);
    }
  });
});

describe('marks that stay with the word before the space', () => {
  test('a single period, and two different marks', () => {
    for (const [split, joined] of [
      ['.', '.'],
      ['.|', '.'],
      ['.| end', '. end'],
      ['.|end', '.end'],
      ['?|!', '?!'],
      ['.|,', '.,'],
    ]) {
      const [first, ...rest] = lines(runs(`Alpha Line |${split}`), 115);
      expect(first).toBe('Alpha ');
      expect(rest.join('')).toBe(`Line ${joined}`);
      expect(minimum(runs(`Alpha Line |${split}`))).toBe(minimum(runs(`Alpha Line ${joined}`)));
    }
  });

  test('a leader without a space, or after a no-break space', () => {
    expect(lines(runs('Alpha Line|.|…'), 105)).toEqual(['Alpha ', 'Line.…']);
    expect(lines(runs('Alpha Line\u00a0|.|…'), 115)).toEqual(['Alpha ', 'Line\u00a0.…']);
  });
});

test('a decimal split across runs still opens a line', () => {
  for (const split of ['.|136', '|.|136'])
    expect(lines(runs(`Alpha Line ${split}`), 115)).toEqual(['Alpha Line ', '.136']);
});

test('a leader after a tab still opens a line', () => {
  const tab = '<w:r><w:tab/></w:r>';
  const whole = lines(run('Alpha') + tab + run('.………'), 85);
  expect(lines(run('Alpha') + tab + runs('.|………'), 85)).toEqual(whole);
});

const pieces = (value: string): FieldAwarePiece[] => {
  let end = 0;
  return value.split('|').map((part) => {
    const start = end;
    end += part.length;
    return { text: part, style: DEFAULT_RUN_STYLE, props: [], start, end };
  });
};

test('only a split mark after a space needs the paragraph text', () => {
  for (const value of ['Line |.|…', 'Line .|…', 'Line| |.|.', 'Line .|136'])
    expect(paragraphWordCuts(pieces(value))).not.toBeNull();
  for (const value of ['Line .…', 'Line |.', 'Line |. next', 'Line.|…', 'etc.|.|.', '3.|5', 'a|a'])
    expect(paragraphWordCuts(pieces(value))).toBeNull();
});

test('the shrink of a justified word does not count a split leader after its space', () => {
  const tail = (value: string) => spaceShrinkWordTail(pieces(value), fixed)(0, 5);
  expect(tail('Line |.|……')).toBeUndefined();
  expect(tail('Line |.|136')).toBeUndefined();
  // A single period belongs to the word, so its width counts.
  expect(tail('Line |.')).toBeGreaterThan(0);
});
