// EN SPACE (U+2002), EM SPACE (U+2003) and FOUR-PER-EM SPACE (U+2005) are line-end white space,
// as U+0020 is (`w:t`, CT_Text, ECMA-376 Part 1 §17.3.3.31; `w:jc`, CT_Jc, §17.3.1.13). The run
// of U+2002 in the result of a text form field (FORMTEXT, §17.16.5.22) is a placeholder
// that takes room.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import type { FieldAwarePiece } from '../field-pieces.ts';
import { isFormFieldPlaceholder, isolateFixedWidthSpaces } from '../fixed-width-spaces.ts';
import { createFixedMeasurer, createLayoutSession, type LayoutSession } from '../index.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import { caretAt } from '../semantic-interaction.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const EN = ' ';
const EM = ' ';
const FOUR_PER_EM = ' ';
const NO_BREAK = ' ';
const THIN = ' ';

/** Every character is 6 pt wide, so a 120 pt line holds 20 characters. */
const measurer = createFixedMeasurer(6, 12);
const MEASURE = 120;
/** 19 characters: one more fits on the line, five do not. */
const WORDS = 'ALPHA BRAVO CHARLIE';

/** 11 pt is the size the fixed measurer's advance describes. */
const run = (text: string, rPr = '<w:sz w:val="22"/>') =>
  `<w:r><w:rPr>${rPr}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (runs: string, pPr = '') =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${runs}</w:p>`;
const aligned = (value: string) => `<w:jc w:val="${value}"/>`;

/** A text form field with `result` as its saved result runs. */
const textFormField = (result: string) =>
  `<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Text1"/><w:enabled/>` +
  `<w:calcOnExit w:val="0"/><w:textInput/></w:ffData></w:fldChar></w:r>` +
  `<w:r><w:instrText xml:space="preserve"> FORMTEXT </w:instrText></w:r>` +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${result}` +
  `<w:r><w:fldChar w:fldCharType="end"/></w:r>`;

function load(body: string): OoxmlPart {
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}

const lay = (part: OoxmlPart, revision = 1, session?: LayoutSession): SemanticLayout =>
  layoutSemanticDocument(part, revision, {
    measurer,
    geometry: { width: MEASURE, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    ...(session ? { session } : {}),
  });

/** Each line as its text, and the start and end of its visible text. */
function rows(body: string) {
  return linesOf(lay(load(body))).map((line) => {
    const ink = line.spans.filter((span) => span.text.trim() !== '');
    const last = ink.at(-1);
    return {
      text: line.spans.map((span) => span.text).join(''),
      height: line.box.height,
      start: ink[0]?.box.x,
      // A word's span holds the U+0020 after it; every character has the same advance.
      end: last && last.box.x + (last.box.width * last.text.trimEnd().length) / last.text.length,
      spans: line.spans,
    };
  });
}

describe('fixed-width spaces at a line end', () => {
  for (const [name, space] of [
    ['EN SPACE', EN],
    ['EM SPACE', EM],
    ['FOUR-PER-EM SPACE', FOUR_PER_EM],
  ] as const) {
    test(`${name} at the paragraph end stays on the line of the last word`, () => {
      const lines = rows(paragraph(run(WORDS + space.repeat(5))));
      expect(lines.map((line) => line.text)).toEqual([WORDS + space.repeat(5)]);
    });

    test(`${name} in a run of its own stays on the line of the last word`, () => {
      const lines = rows(paragraph(run(WORDS) + run(space.repeat(5))));
      expect(lines).toHaveLength(1);
    });

    test(`a line ends after a run of ${name}, and the next line starts with the next word`, () => {
      const lines = rows(paragraph(run(`${WORDS}${space.repeat(5)}DELTA ECHO`)));
      expect(lines.map((line) => line.text)).toEqual([WORDS + space.repeat(5), 'DELTA ECHO']);
      expect(lines[1]!.start).toBe(0);
    });

    test(`one ${name} that fits is a place to end the line`, () => {
      const lines = rows(paragraph(run(`ALPHA BRAVO ALPHA${space}CHARLIE`)));
      expect(lines.map((line) => line.text)).toEqual([`ALPHA BRAVO ALPHA${space}`, 'CHARLIE']);
    });
  }

  test('a run of EN SPACE longer than a line hangs on one line', () => {
    const lines = rows(paragraph(run(`ALPHA${EN.repeat(60)}DELTA`)));
    expect(lines.map((line) => line.text)).toEqual([`ALPHA${EN.repeat(60)}`, 'DELTA']);
  });

  test('a run of EN SPACE that opens a paragraph and is longer than a line is not cut', () => {
    const lines = rows(paragraph(run(`${EN.repeat(30)}DELTA`)));
    expect(lines.map((line) => line.text)).toEqual([EN.repeat(30), 'DELTA']);
    // It hangs: its box ends at the text edge, as the box of a run of U+0020 does.
    expect(lines[0]!.spans[0]!.box).toMatchObject({ x: 0, width: MEASURE });
    expect(lines[1]!.start).toBe(0);
  });

  test('EN SPACE mixed with U+0020 hangs as one run of spaces', () => {
    const lines = rows(paragraph(run(`${WORDS} ${EN} ${EM}${EN} `)));
    expect(lines).toHaveLength(1);
  });

  test('a no-break space and a thin space still take room and move their word', () => {
    for (const space of [NO_BREAK, THIN]) {
      const lines = rows(paragraph(run(WORDS + space.repeat(5))));
      expect(lines.map((line) => line.text)).toEqual(['ALPHA BRAVO ', `CHARLIE${space.repeat(5)}`]);
    }
  });

  test('EN SPACE hangs after East Asian text as after a word', () => {
    const han = '\u4e00'.repeat(19);
    expect(rows(paragraph(run(han + EN.repeat(5))))).toHaveLength(1);
    const lines = rows(paragraph(run(`${han}${EN.repeat(5)}\u4e8c\u4e8c`)));
    expect(lines.map((line) => line.text)).toEqual([han + EN.repeat(5), '\u4e8c\u4e8c']);
  });

  test('EN SPACE that opens a paragraph takes room', () => {
    const [line] = rows(paragraph(run(`${EN.repeat(3)}ALPHA`)));
    expect(line!.start).toBe(18);
  });

  test('a line of only EN SPACE takes the height of the paragraph mark', () => {
    const large = '<w:sz w:val="44"/>';
    const [empty] = rows(paragraph(''));
    const [spaces] = rows(paragraph(run(EN.repeat(3), large)));
    const [ink] = rows(paragraph(run('A', large)));
    expect(ink!.height).toBeCloseTo(24, 6);
    expect(spaces!.height).toBeCloseTo(empty!.height, 6);
    expect(spaces!.height).toBeLessThan(24);
  });
});

describe('fixed-width spaces and paragraph alignment', () => {
  test('a right-aligned line ends its visible text at the text edge', () => {
    const [fits] = rows(paragraph(run(`ALPHA BRAVO${EN.repeat(5)}`), aligned('right')));
    expect(fits!.end).toBeCloseTo(MEASURE, 6);
    const lines = rows(paragraph(run(WORDS + EN.repeat(5)), aligned('right')));
    expect(lines).toHaveLength(1);
    expect(lines[0]!.end).toBeCloseTo(MEASURE, 6);
    expect(lines[0]!.start).toBeCloseTo(MEASURE - 19 * 6, 6);
  });

  test('U+0020 before the hanging spaces hangs with them', () => {
    for (const text of [`ALPHA BRAVO ${EN.repeat(3)}`, `${WORDS} ${EN.repeat(5)} `]) {
      const lines = rows(paragraph(run(text), aligned('right')));
      expect(lines).toHaveLength(1);
      expect(lines[0]!.end).toBeCloseTo(MEASURE, 6);
    }
  });

  test('a centered line centers its visible text', () => {
    for (const text of [`ALPHA BRAVO${EM.repeat(5)}`, WORDS + EM.repeat(5)]) {
      const lines = rows(paragraph(run(text), aligned('center')));
      expect(lines).toHaveLength(1);
      expect((lines[0]!.start! + lines[0]!.end!) / 2).toBeCloseTo(MEASURE / 2, 6);
    }
  });

  test('an ideographic space after the hanging spaces hangs with them', () => {
    const lines = rows(
      paragraph(run(`ALPHA BRAVO${EN.repeat(3)}\u3000${EN.repeat(8)}DELTA`), aligned('center'))
    );
    expect(lines).toHaveLength(2);
    expect((lines[0]!.start! + lines[0]!.end!) / 2).toBeCloseTo(MEASURE / 2, 6);
  });

  test('a justified line ends its last word at the text edge before the spaces', () => {
    const lines = rows(
      paragraph(run(`AAA BBB CCC DDDD${EN.repeat(3)}EEEEEEEE FFF`), aligned('both'))
    );
    expect(lines.map((line) => line.text)).toEqual([
      `AAA BBB CCC DDDD${EN.repeat(3)}`,
      'EEEEEEEE FFF',
    ]);
    expect(lines[0]!.end).toBeCloseTo(MEASURE, 6);
    // The last line keeps its natural spacing.
    expect(lines[1]!.end).toBeCloseTo(12 * 6, 6);
  });

  test('a justified paragraph that ends with EN SPACE keeps one unjustified line', () => {
    const lines = rows(paragraph(run(WORDS + EN.repeat(5)), aligned('both')));
    expect(lines).toHaveLength(1);
    expect(lines[0]!.end).toBeCloseTo(19 * 6, 6);
  });

  test('justification does not stretch EN SPACE inside a line', () => {
    const [line] = rows(paragraph(run(`AAA${EN}BBB CCC DDDD EEEEEEEE FFF`), aligned('both')));
    const at = (text: string) => line!.spans.find((span) => span.text.trim() === text)!.box.x;
    // The word after the space starts one natural advance after it; U+0020 takes the slack.
    expect(at('BBB') - at('AAA')).toBeCloseTo(4 * 6, 6);
    expect(at('CCC') - at('BBB')).toBeGreaterThan(4 * 6 + 1);
    expect(line!.end).toBeCloseTo(MEASURE, 6);
  });

  test('a line without fixed-width spaces keeps a hanging zero-width space in its width', () => {
    const lines = rows(paragraph(run('ALPHA BRAVO CHARLIE  \u200bDELTA'), aligned('right')));
    // The space before the zero-width space stays inside the aligned width.
    const word = lines[0]!.spans.find((span) => span.text === 'CHARLIE ')!;
    expect(word.box.x + word.box.width).toBe(MEASURE);
  });

  test('a right-aligned line that ends with U+0020 only is unchanged', () => {
    const [line] = rows(paragraph(run(`${WORDS}     `), aligned('right')));
    expect(line!.end).toBeCloseTo(MEASURE, 6);
  });
});

describe('a blank dropdown choice', () => {
  const size = '<w:sz w:val="44"/>';
  function dropdown(value: string, saved: boolean) {
    return (
      '<w:r><w:fldChar w:fldCharType="begin"><w:ffData>' +
      '<w:name w:val="Selection"/><w:enabled/><w:ddList>' +
      `<w:listEntry w:val="${value}"/><w:listEntry w:val="Item"/>` +
      '</w:ddList></w:ffData></w:fldChar></w:r>' +
      `<w:r><w:rPr>${size}</w:rPr><w:instrText> FORMDROPDOWN </w:instrText></w:r>` +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      (saved ? run(value) : '') +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    );
  }

  for (const saved of [false, true]) {
    test(`one field keeps its height, width, and model range (saved result: ${saved})`, () => {
      for (const value of ['   ', EN.repeat(3)]) {
        for (const alignment of ['right', 'center']) {
          const layout = (end: string) => rows(paragraph(run('A') + end, aligned(alignment)))[0]!;
          const selected = layout(dropdown(value, saved));
          const control = layout(run('000', size));
          expect(selected.text).toBe('A' + value);
          expect(selected.height).toBeCloseTo(control.height, 4);
          expect(selected.start).toBeCloseTo(control.start!, 4);
          const spans = selected.spans.filter((span) => span.fieldAtom);
          expect(spans.length).toBeGreaterThan(0);
          for (const span of spans) {
            expect(span.fieldAtom?.formControl?.kind).toBe('dropdown');
            expect(span.range).toMatchObject({ start: 1, end: 2 });
          }
          expect(layout(run(value, size)).height).toBeLessThan(selected.height);
        }
      }
    });
  }
});

describe('the placeholder of an empty text form field', () => {
  const placeholder = textFormField(run(EN.repeat(5)));

  test('moves to the next line with the word before it', () => {
    const lines = rows(paragraph(run(WORDS) + placeholder));
    expect(lines.map((line) => line.text)).toEqual(['ALPHA BRAVO ', `CHARLIE${EN.repeat(5)}`]);
  });

  test('moves to the next line alone after U+0020, and takes room there', () => {
    const lines = rows(paragraph(run(`${WORDS} `) + placeholder));
    expect(lines.map((line) => line.text)).toEqual([`${WORDS} `, EN.repeat(5)]);
    expect(lines[1]!.spans[0]!.box).toMatchObject({ x: 0, width: 30 });
  });

  test('keeps the word after it on its line', () => {
    const lines = rows(paragraph(run('ALPHA BRAVO ') + placeholder + run('CHARLIE')));
    expect(lines.map((line) => line.text)).toEqual(['ALPHA BRAVO ', `${EN.repeat(5)}CHARLIE`]);
    expect(lines[1]!.start).toBe(30);
  });

  test('counts in the width of a right-aligned and of a centered line', () => {
    const [right] = rows(paragraph(run('LABEL: ') + placeholder, aligned('right')));
    const field = right!.spans.at(-1)!;
    expect(field.box.x + field.box.width).toBeCloseTo(MEASURE, 6);
    // The label ends before its own U+0020 and the 30 pt placeholder.
    expect(right!.end).toBeCloseTo(MEASURE - 30 - 6, 6);
    const [center] = rows(paragraph(run('LABEL: ') + placeholder, aligned('center')));
    expect(center!.start).toBeCloseTo((MEASURE - 12 * 6) / 2, 6);
  });

  test('aligned tabs measure a blank field with the same digit advances as the line', () => {
    const lines = (result: string, align: 'right' | 'center' | 'decimal') => {
      const stop = align === 'center' ? 1200 : 2400;
      const body = paragraph(
        '<w:r><w:tab/></w:r>' + run('Label ') + result,
        `<w:tabs><w:tab w:val="${align}" w:pos="${stop}"/></w:tabs>`
      );
      return linesOf(
        layoutSemanticDocument(load(body), 1, {
          measurer: {
            ...measurer,
            measure: (text) => text.length * 6 + (text.match(/0/g)?.length ?? 0) * 2,
          },
          geometry: {
            width: MEASURE,
            height: 400,
            margin: { top: 0, bottom: 0, left: 0, right: 0 },
          },
        })
      );
    };
    // The label uses 36 pt. Five en spaces use 40 pt in a field and 30 pt in ordinary text.
    for (const field of [placeholder, textFormField(run(EN).repeat(5))]) {
      for (const align of ['right', 'center', 'decimal'] as const) {
        const result = lines(field, align);
        expect(result).toHaveLength(1);
        const spans = result[0]!.spans;
        expect(spans.find((span) => span.text === 'Label ')!.box.x).toBe(
          align === 'center' ? 22 : 44
        );
        expect(spans.map((span) => span.text).join('')).toBe('\tLabel ' + EN.repeat(5));
        const last = spans.at(-1)!;
        expect(last.box.x + last.box.width).toBe(align === 'center' ? 98 : 120);
      }
    }
    expect(lines(run(EN.repeat(5)), 'right')[0]!.spans[1]!.box.x).toBe(54);
  });

  test('sets the height of a line that holds nothing else', () => {
    const [line] = rows(paragraph(textFormField(run(EN.repeat(5), '<w:sz w:val="44"/>'))));
    expect(line!.height).toBeCloseTo(24, 6);
  });

  test('ends at the first other character of the result', () => {
    // The leading space takes room; the fifteen spaces after the letter hang on that line.
    const lines = rows(paragraph(run(WORDS) + textFormField(run(`${EN}X${EN.repeat(15)}`))));
    expect(lines.map((line) => line.text)).toEqual([
      'ALPHA BRAVO ',
      `CHARLIE${EN}X${EN.repeat(15)}`,
    ]);
  });

  test('EN SPACE after text in the result is white space', () => {
    const field = textFormField(run('CHARLIE') + run(EN.repeat(5)));
    expect(rows(paragraph(run('ALPHA BRAVO ') + field))).toHaveLength(1);
  });

  test('takes room in a right-to-left paragraph too', () => {
    const hebrew =
      '\u05d0\u05d1\u05d2\u05d3\u05d4 \u05d5\u05d6\u05d7\u05d8\u05d9 \u05db\u05dc\u05de\u05e0\u05e1\u05e2\u05e4';
    const rtl = '<w:rtl/><w:sz w:val="22"/><w:szCs w:val="22"/>';
    const lines = rows(paragraph(run(hebrew, rtl) + placeholder, '<w:bidi/>'));
    expect(lines).toHaveLength(2);
    const plain = rows(paragraph(run(hebrew + EN.repeat(5), rtl), '<w:bidi/>'));
    expect(plain).toHaveLength(1);
  });

  test('holds one run for each space, as a saved empty field does', () => {
    const fiveRuns = textFormField(run(EN).repeat(5));
    const lines = rows(paragraph(run(WORDS) + fiveRuns));
    expect(lines.map((line) => line.text)).toEqual(['ALPHA BRAVO ', `CHARLIE${EN.repeat(5)}`]);
  });

  test('counts in the centered width of a right-to-left line', () => {
    const rtl = '<w:rtl/><w:sz w:val="22"/><w:szCs w:val="22"/>';
    const field = textFormField(run(EN.repeat(5), rtl));
    const [line] = rows(
      paragraph(run('\u05d0\u05d1\u05d2', rtl) + field, `<w:bidi/>${aligned('center')}`)
    );
    // Three letters and the 30 pt placeholder are centered together.
    expect(line!.end! - line!.start!).toBeCloseTo(18, 6);
    const spaces = line!.spans.find((span) => span.text.startsWith(EN))!;
    const left = Math.min(line!.start!, spaces.box.x);
    expect(left).toBeCloseTo((MEASURE - 48) / 2, 6);
  });

  test('takes room in a table cell', () => {
    const cell = (content: string) =>
      `<w:tbl><w:tblPr><w:tblW w:w="2400" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
      `<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>` +
      `</w:tblPr><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc><w:tcPr>` +
      `<w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr></w:tbl>`;
    const texts = (body: string) =>
      rows(body)
        .map((line) => line.text)
        .filter((text) => text !== '');
    expect(texts(cell(paragraph(run(WORDS) + placeholder)))).toEqual([
      'ALPHA BRAVO ',
      `CHARLIE${EN.repeat(5)}`,
    ]);
    expect(texts(cell(paragraph(run(WORDS + EN.repeat(5)))))).toEqual([WORDS + EN.repeat(5)]);
  });

  test('keeps its room in a paragraph joined by a style separator', () => {
    const lead = `<w:p><w:pPr><w:rPr><w:vanish/><w:specVanish/></w:rPr></w:pPr>${run('ALPHA ')}</w:p>`;
    const lines = rows(lead + paragraph(run('BRAVO CHARLIE') + placeholder));
    expect(lines.map((line) => line.text)).toEqual(['ALPHA BRAVO ', `CHARLIE${EN.repeat(5)}`]);
  });

  test('is cut like a long word when it does not fit on a line of its own', () => {
    // 24 characters without a place to end a line, on a line of 20.
    const lines = rows(paragraph(run('ALPHABRAVOCHARLIEDE') + placeholder));
    expect(lines.map((line) => line.text)).toEqual([`ALPHABRAVOCHARLIEDE${EN}`, EN.repeat(4)]);
  });

  test('starts after result text that is not shown', () => {
    const hidden = run('OLD', '<w:vanish/><w:sz w:val="22"/>');
    const lines = rows(paragraph(run(WORDS) + textFormField(hidden + run(EN.repeat(5)))));
    expect(lines).toHaveLength(2);
  });

  test('stays whole and keeps the next word when text that is not shown stands in or after it', () => {
    const hidden = run('OLD', '<w:vanish/><w:sz w:val="22"/>');
    const split = textFormField(run(EN.repeat(2)) + hidden + run(EN.repeat(3)));
    expect(rows(paragraph(run('ALPHA BRAVO CHARL') + split)).map((line) => line.text)).toEqual([
      'ALPHA BRAVO ',
      `CHARL${EN.repeat(5)}`,
    ]);
    const lines = rows(paragraph(run('ALPHA BRAVO CHA') + placeholder + hidden + run('MARK')));
    expect(lines.map((line) => line.text)).toEqual(['ALPHA BRAVO ', `CHA${EN.repeat(5)}MARK`]);
  });

  test('a simple field that is a text form field has a placeholder too', () => {
    const simple = `<w:fldSimple w:instr=" FORMTEXT ">${run(EN.repeat(5))}</w:fldSimple>`;
    const lines = rows(paragraph(run(WORDS) + simple));
    expect(lines.map((line) => line.text)).toEqual(['ALPHA BRAVO ', `CHARLIE${EN.repeat(5)}`]);
    expect(lines[1]!.spans.at(-1)!.box.width).toBe(30);
    const other = `<w:fldSimple w:instr=" MERGEFIELD name ">${run(EN.repeat(5))}</w:fldSimple>`;
    expect(rows(paragraph(run(WORDS) + other))).toHaveLength(1);
  });

  test('keeps its room when its run is a tracked insertion', () => {
    const inserted = `<w:ins w:id="1" w:author="A" w:date="2020-01-01T00:00:00Z">${run(EN.repeat(5))}</w:ins>`;
    expect(rows(paragraph(run(WORDS) + textFormField(inserted)))).toHaveLength(2);
  });

  test('a field that is not a text form field has no placeholder', () => {
    const field =
      `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
      `<w:r><w:instrText xml:space="preserve"> MERGEFIELD name </w:instrText></w:r>` +
      `<w:r><w:fldChar w:fldCharType="separate"/></w:r>${run(EN.repeat(5))}` +
      `<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
    expect(rows(paragraph(run(WORDS) + field))).toHaveLength(1);
  });

  test('EM SPACE as the whole result is white space', () => {
    expect(rows(paragraph(run(WORDS) + textFormField(run(EM.repeat(3)))))).toHaveLength(1);
  });
});

describe('caret and incremental layout', () => {
  test('the caret has a place at every offset of the hanging spaces', () => {
    const layout = lay(load(paragraph(run(WORDS + EN.repeat(5)))));
    const paragraphId = linesOf(layout)[0]!.spans[0]!.range.paragraphId;
    const xs = Array.from({ length: 6 }, (_, index) => {
      const caret = caretAt(layout, { paragraphId, offset: WORDS.length + index }, measurer);
      expect(caret).not.toBeNull();
      expect(caret!.y).toBe(0);
      return caret!.x;
    });
    expect(xs[0]).toBeCloseTo(19 * 6, 6);
    for (let index = 1; index < xs.length; index += 1) {
      expect(xs[index]!).toBeGreaterThanOrEqual(xs[index - 1]!);
    }
  });

  test('the caret steps through a placeholder by the advance of each space', () => {
    const layout = lay(load(paragraph(run('LABEL: ') + textFormField(run(EN.repeat(5))))));
    const paragraphId = linesOf(layout)[0]!.spans[0]!.range.paragraphId;
    const at = (offset: number) => caretAt(layout, { paragraphId, offset }, measurer)!.x;
    for (let index = 0; index <= 5; index += 1)
      expect(at(7 + index)).toBeCloseTo(42 + index * 6, 6);
  });

  test('an edit beside the spaces lays out as a full pass does', () => {
    const body = (word: string) =>
      paragraph(run('first paragraph')) +
      paragraph(run(`${word}${EN.repeat(5)}DELTA ECHO`), aligned('both')) +
      paragraph(run(WORDS) + textFormField(run(EN.repeat(5))), aligned('right')) +
      paragraph(run('last paragraph'));
    const shape = (layout: SemanticLayout) =>
      JSON.stringify(
        linesOf(layout).map((line) => ({ box: line.box, spans: line.spans.map((span) => span) }))
      );
    const session = createLayoutSession();
    lay(load(body(WORDS)), 1, session);
    const edited = load(body('ALPHA BRAVO CHARLI'));
    expect(shape(lay(edited, 2, session))).toBe(shape(lay(edited, 2)));
  });
});

describe('isolateFixedWidthSpaces', () => {
  const piece = (text: string, start: number): FieldAwarePiece => ({
    text,
    props: [],
    style: DEFAULT_RUN_STYLE,
    start,
    end: start + text.length,
  });

  test('returns the same pieces when none holds a fixed-width space', () => {
    const pieces = [piece('ALPHA ', 0), piece(`BRAVO${NO_BREAK}${THIN}`, 6)];
    expect(isolateFixedWidthSpaces(pieces)).toBe(pieces);
  });

  test('gives each run of spaces its own piece and keeps every model offset', () => {
    const out = isolateFixedWidthSpaces([piece(`AB${EN}${EM} CD${FOUR_PER_EM}`, 3)]);
    expect(out.map((part) => [part.text, part.start, part.end])).toEqual([
      ['AB', 3, 5],
      [`${EN}${EM}`, 5, 7],
      [' CD', 7, 10],
      [FOUR_PER_EM, 10, 11],
    ]);
    expect(out.some(isFormFieldPlaceholder)).toBe(false);
  });
});

describe('lines of only spaces', () => {
  /** A paragraph mark of 22 pt: twice the height of the 11 pt runs. */
  const bigMark = '<w:rPr><w:sz w:val="44"/></w:rPr>';

  test('a wrapped blank line uses its final space or tab, even across run sizes', () => {
    const stop = '<w:tabs><w:tab w:val="left" w:pos="2300"/></w:tabs>';
    const large = '<w:sz w:val="32"/>';
    const tab = `<w:r><w:rPr>${large}</w:rPr><w:tab/></w:r>`;
    const wrapped = (lead: string) => {
      const lines = rows(paragraph(lead + run('Tail'), stop + bigMark));
      expect(lines).toHaveLength(2);
      expect(lines[0]!.text).toMatch(/^[ \t]+$/);
      expect(lines[1]!.text).toBe('Tail');
      return lines[0]!.height;
    };
    expect(wrapped(tab)).toBeCloseTo((12 * 16) / 11, 3);
    expect(wrapped(tab + run(' '))).toBeCloseTo(12, 3);
    expect(wrapped(run(' '.repeat(5), large) + run(' '.repeat(12)))).toBeCloseTo(12, 3);
    expect(rows(paragraph(tab, stop + bigMark))[0]!.height).toBeCloseTo(24, 3);
  });

  test('a line of only spaces that does not end its paragraph takes the height of its spaces', () => {
    const lines = rows(paragraph(run(' '.repeat(25)) + run('x'), bigMark));
    expect(lines.map((line) => line.text.trim())).toEqual(['', 'x']);
    expect(lines[0]!.height).toBeCloseTo(lines[1]!.height, 3);
    // An en space that hangs after the spaces is a space there too.
    const withEn = rows(paragraph(run(' '.repeat(25)) + run(`${EN}x`), bigMark));
    expect(withEn[0]!.height).toBeCloseTo(lines[0]!.height, 3);
  });

  test('the last line of only spaces keeps the height of the paragraph mark', () => {
    const [only] = rows(paragraph(run(' '.repeat(5)), bigMark));
    const [text] = rows(paragraph(run('x'), bigMark));
    expect(only!.height).toBeCloseTo(2 * text!.height, 3);
  });

  test('a later run of U+2002 in a text form field result opens the next line after spaces', () => {
    const lines = rows(paragraph(textFormField(run(' '.repeat(25)) + run(EN))));
    expect(lines).toHaveLength(2);
    expect(lines[1]!.text).toContain(EN);
    // One run for each en space, as saved fields hold them: the whole run opens the next line.
    const split = rows(paragraph(textFormField(run(' '.repeat(25)) + run(EN).repeat(3))));
    expect(split).toHaveLength(2);
    expect(split[1]!.text).toContain(EN.repeat(3));
    // Outside a field the same en space hangs with the spaces.
    expect(rows(paragraph(run(' '.repeat(25)) + run(EN)))).toHaveLength(1);
  });
});
