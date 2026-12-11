// Spaces that end the text after a center or right stop (`w:tab` in `w:tabs`, Custom Tab Stop,
// `CT_TabStop`, ECMA-376 Part 1, 17.3.1.37; `ST_TabJc`, 17.18.84).
//
// The stop aligns the text without those spaces: they follow the aligned text. Spaces before
// the text, and no-break spaces, are part of it. A decimal stop without a decimal character or
// a digit aligns the end of the whole text, its end spaces included.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type LineRecord } from '../semantic-records.ts';
import { elevenPointDefaults } from './fixtures/eleven-point-defaults.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 12);
const NBSP = ' ';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const tab = '<w:r><w:tab/></w:r>';
const lineBreak = '<w:r><w:br/></w:r>';
const stops = (...list: (readonly [string, number])[]) =>
  `<w:tabs>${list.map(([val, pt]) => `<w:tab w:val="${val}" w:pos="${pt * 20}"/>`).join('')}</w:tabs>`;

/** One paragraph 400pt wide, 6pt per character. */
function layout(content: string, pPr: string, compatibilityMode = 15) {
  const read = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:p><w:pPr>${pPr}</w:pPr>${content}</w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return linesOf(
    layoutSemanticDocument(read.part, 1, {
      measurer,
      styleCascade: elevenPointDefaults(),
      compatibilityMode,
      geometry: { width: 400, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    })
  ) as LineRecord[];
}

/** The left and right edge of the first run of visible characters that holds `word`. */
function ink(line: LineRecord, word: string) {
  const span = line.spans.find((candidate) => candidate.text.includes(word))!;
  const before = span.text.slice(0, span.text.indexOf(word));
  const left = span.box.x + measurer.measure(before, span.style);
  return { left, right: left + measurer.measure(word, span.style) };
}

describe('spaces that end the text after an aligned stop', () => {
  for (const count of [0, 5, 60]) {
    test(`${count} end spaces: the word ends at a right stop`, () => {
      for (const mode of [15, 14]) {
        const lines = layout(
          run('ab') + tab + run(`omega${' '.repeat(count)}`),
          stops(['right', 400]),
          mode
        );
        expect(lines).toHaveLength(1);
        expect(ink(lines[0]!, 'omega')).toEqual({ left: 370, right: 400 });
      }
    });

    test(`${count} end spaces: the word is centered on a center stop`, () => {
      const lines = layout(
        run('ab') + tab + run(`omega${' '.repeat(count)}`),
        stops(['center', 200])
      );
      expect(lines).toHaveLength(1);
      expect(ink(lines[0]!, 'omega')).toEqual({ left: 185, right: 215 });
    });
  }

  test('spaces before another tab follow the aligned text, and the next tab starts after them', () => {
    const lines = layout(
      run('ab') + tab + run('omega    ') + tab + run('end'),
      stops(['center', 200], ['right', 400])
    );
    expect(lines).toHaveLength(1);
    expect(ink(lines[0]!, 'omega')).toEqual({ left: 185, right: 215 });
    expect(ink(lines[0]!, 'end')).toEqual({ left: 382, right: 400 });
    const second = lines[0]!.spans.findLast((span) => span.text === '\t')!;
    expect(second.box.x).toBe(239);
  });

  test('spaces before a line break follow the aligned text', () => {
    const lines = layout(
      run('ab') + tab + run('omega    ') + lineBreak + run('next'),
      stops(['right', 400])
    );
    expect(lines).toHaveLength(2);
    expect(ink(lines[0]!, 'omega')).toEqual({ left: 370, right: 400 });
  });

  test('end spaces of text that ends at the right edge follow it', () => {
    // 246pt centered on 300pt would end at 423pt: the words end at the 400pt edge.
    const text = Array.from({ length: 7 }, () => 'wwwww').join(' ');
    const lines = layout(tab + run(`${text}        `), stops(['center', 300]));
    expect(lines).toHaveLength(1);
    const first = lines[0]!.spans.find((span) => span.text.trim() !== '')!;
    expect(first.box.x).toBe(154);
  });
});

describe('controls', () => {
  test('spaces before the text are part of the aligned text', () => {
    const right = layout(run('ab') + tab + run('    omega'), stops(['right', 400]));
    expect(ink(right[0]!, 'omega')).toEqual({ left: 370, right: 400 });
    expect(right[0]!.spans.find((span) => span.text === '\t')!.box.width).toBe(334);
    // Four spaces and the word are 54pt, centered on 200pt.
    const center = layout(run('ab') + tab + run('    omega'), stops(['center', 200]));
    expect(ink(center[0]!, 'omega')).toEqual({ left: 197, right: 227 });
  });

  test('no-break spaces at the end are part of the aligned text', () => {
    const lines = layout(run('ab') + tab + run(`omega${NBSP.repeat(4)}`), stops(['right', 400]));
    expect(ink(lines[0]!, 'omega')).toEqual({ left: 346, right: 376 });
  });

  test('a decimal stop without a decimal character or a digit aligns the end of the text with its spaces', () => {
    const lines = layout(run('ab') + tab + run('omega    '), stops(['decimal', 300]));
    expect(ink(lines[0]!, 'omega')).toEqual({ left: 246, right: 276 });
  });

  test('a decimal stop keeps the decimal character on the stop before end spaces', () => {
    const lines = layout(run('ab') + tab + run('12.5    '), stops(['decimal', 300]));
    expect(ink(lines[0]!, '12.5').left).toBe(288);
  });
});
