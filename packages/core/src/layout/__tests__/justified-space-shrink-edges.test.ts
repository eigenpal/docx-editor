import { expect, test } from 'bun:test';
import { layoutContext, load } from './anchored-drawing-test-fixtures.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type LineRecord, type TextMeasurer } from '../semantic-records.ts';

// A justified line (`w:jc` `both`, CT_Jc, ECMA-376 Part 1 §17.3.1.13) in a modern mode keeps
// the word that overflows it when its spaces can give up a quarter of their advance. The
// spaces before the line's first character, and a space directly before or after an inline
// object (`w:drawing`, CT_Drawing, §17.3.3.9), keep their advance: they lend nothing.

// A letter is 10pt and a space 4pt, so each lending space gives up at most 1pt.
const measurer: TextMeasurer = {
  measure(text, style) {
    let width = 0;
    for (const c of text) width += c === ' ' ? 4 + (style.shaping?.wordSpacingPt ?? 0) : 10;
    return width;
  },
  lineMetrics: () => ({ height: 14, baseline: 11 }),
};

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
  'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" ' +
  'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
/** A 30pt square inline picture. */
const picture =
  '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
  '<wp:extent cx="381000" cy="381000"/><wp:docPr id="1" name="pic"/>' +
  `<a:graphic><a:graphicData uri="${PIC}"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name=""/>` +
  '<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId1"/><a:stretch><a:fillRect/>' +
  '</a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:ext cx="381000" cy="381000"/></a:xfrm>' +
  '<a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline>' +
  '</w:drawing></w:r>';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

function firstLine(
  runs: string,
  width: number,
  compatibilityMode = 15,
  align = 'both'
): LineRecord {
  const part = load(
    `<w:document ${NS}><w:body><w:p><w:pPr><w:jc w:val="${align}"/></w:pPr>${runs}</w:p>` +
      `<w:sectPr><w:pgSz w:w="${(width + 50) * 20}" w:h="6000"/>` +
      '<w:pgMar w:left="500" w:right="500" w:top="500" w:bottom="500"/></w:sectPr></w:body></w:document>'
  );
  const result = layoutSemanticDocument(part, 1, {
    measurer,
    compatibilityMode,
    inlineDrawingLayout: layoutContext(part),
  });
  return linesOf(result)[0]!;
}
const text = (line: LineRecord) => line.spans.map((span) => span.text).join('');
const startOf = (line: LineRecord, word: string) =>
  line.spans.find((span) => span.text.startsWith(word))!.box.x;

test('a space before the first character of a line lends nothing', () => {
  // " aa bb cc dd ee" is 120pt. Its four inner spaces lend 4pt; the opening space lends none.
  const leading = run(' ') + run('aa bb cc dd ee ff gg');
  expect(text(firstLine(leading, 116.5)).trimEnd()).toBe(' aa bb cc dd ee');
  expect(text(firstLine(leading, 115.5)).trimEnd()).toBe(' aa bb cc dd');
  // Without the opening space the same four spaces keep the word at the same shortfall.
  expect(text(firstLine(run('aa bb cc dd ee ff gg'), 112.5)).trimEnd()).toBe('aa bb cc dd ee');
});

test('a line with an inline picture shrinks its spaces, except the two beside the picture', () => {
  // "aa bb [picture] cc dd ee" is 150pt with five spaces. Three of them lend 3pt.
  const runs = run('aa bb ') + picture + run(' cc dd ee ff gg');
  const kept = firstLine(runs, 147.5);
  expect(text(kept).trimEnd()).toBe('aa bb  cc dd ee');
  // The spaces beside the picture keep their 4pt; the others give up 2.5pt between them.
  expect(startOf(kept, 'cc') - startOf(kept, 'bb')).toBeCloseTo(20 + 4 + 30 + 4, 6);
  expect(startOf(kept, 'ee') - startOf(kept, 'cc')).toBeCloseTo(48 - (2.5 * 2) / 3, 6);
  // 3.5pt is more than the three lending spaces give, though five spaces could.
  expect(text(firstLine(runs, 146.5)).trimEnd()).toBe('aa bb  cc dd');
});

test('a line of one word keeps its second word when its one space can give up a quarter', () => {
  // "aa bb" is 44pt with one space that lends up to 1pt; the line without "bb" has no space
  // to stretch, so the shrink always costs less than the stretch it saves.
  const words = run('aa bb');
  expect(text(firstLine(words, 43.5)).trimEnd()).toBe('aa bb');
  expect(text(firstLine(words, 42.5)).trimEnd()).toBe('aa');
  // Compatibility mode 14 does not shrink spaces at all.
  expect(text(firstLine(words, 43.5, 14)).trimEnd()).toBe('aa');
});

test('a line of tabs and spaces alone does not shrink to keep its first word', () => {
  // The tab reaches the 36pt default stop; "bb" then ends at 60pt. The space before it could
  // lend the missing 0.5pt, but the tab and the space hold no word, so "bb" wraps.
  const runs = '<w:r><w:tab/></w:r>' + run(' bb cc');
  expect(text(firstLine(runs, 60.5))).toContain('bb');
  expect(text(firstLine(runs, 59.5))).not.toContain('bb');
});

// The empty result of a text form field (FORMTEXT, §17.16.5.22; `w:fldChar`, CT_FldChar,
// §17.16.18) shows one run of U+2002 for each space. That placeholder takes the advance of a
// digit zero for each space and allows no line end before, inside, or after it.
const formField = (spaces: number) =>
  '<w:r><w:fldChar w:fldCharType="begin"><w:ffData><w:name w:val="Text1"/><w:enabled/>' +
  '<w:calcOnExit w:val="0"/><w:textInput/></w:ffData></w:fldChar></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> FORMTEXT </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  run(' ').repeat(spaces) +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

test('a form field placeholder that overflows inside its spaces borrows space with the word after it', () => {
  // "a b … l " is 168pt with twelve lending spaces. The 50pt placeholder and "." end at 228pt.
  const runs = run('a b c d e f g h i j k l ') + formField(5) + run('.');
  // The fifth placeholder space crosses 217pt. The word needs 11pt, and the spaces lend 12pt.
  expect(text(firstLine(runs, 217)).replace(/ /g, '_')).toBe('a b c d e f g h i j k l _____.');
  // At 214pt the word needs 14pt, so the placeholder and the period move to the next line.
  expect(text(firstLine(runs, 214)).trimEnd()).toBe('a b c d e f g h i j k l');
});

const WORDS = 'a b c d e f g h i j k l ';
const EN_SPACES = '\u2002'.repeat(5);
/** The same field with its five spaces in one run. */
const singleRunField = formField(5).replace(run('\u2002').repeat(5), run(EN_SPACES));
const textField = { split: formField(5), single: singleRunField };

for (const [name, field] of Object.entries(textField)) {
  test(`a ${name} form field placeholder that ends the paragraph borrows space as digits do`, () => {
    // The label is 168pt with twelve lending spaces, and the placeholder is 50pt: 218pt.
    for (const [width, fits] of [
      [218, true],
      [217, true],
      [212, true],
      [206.5, true],
      [205.5, false],
      [204, false],
    ] as const) {
      const line = firstLine(run(WORDS) + field, width);
      const digits = firstLine(run(WORDS) + run('00000'), width);
      expect(text(line)).toBe(fits ? WORDS + EN_SPACES : WORDS);
      expect(text(digits)).toBe(fits ? WORDS + '00000' : WORDS);
      if (!fits) continue;
      // The U+0020 spaces give up the shortfall. Each placeholder space keeps its 10pt.
      const spans = line.spans.filter((span) => span.text.startsWith('\u2002'));
      const last = spans.at(-1)!;
      expect(spans.reduce((sum, span) => sum + span.box.width, 0)).toBeCloseTo(50, 6);
      expect(last.box.x + last.box.width - line.spans[0]!.box.x).toBeCloseTo(width, 6);
      expect(startOf(line, '\u2002')).toBeCloseTo(startOf(digits, '0'), 6);
      // The field text keeps its model offsets.
      expect(spans[0]!.range.start).toBe(WORDS.length);
      expect(last.range.end).toBe(WORDS.length + 5);
    }
  });

  test(`a ${name} placeholder before the paragraph's closing spaces borrows space too`, () => {
    const line = firstLine(run(WORDS) + field + run('  '), 212);
    expect(text(line)).toBe(WORDS + EN_SPACES + '  ');
    const last = line.spans.filter((span) => span.text.startsWith('\u2002')).at(-1)!;
    expect(last.box.x + last.box.width - line.spans[0]!.box.x).toBeCloseTo(212, 6);
  });

  test(`a ${name} placeholder keeps the wrap without a space-shrink rule`, () => {
    for (const mode of [14, 12]) {
      expect(text(firstLine(run(WORDS) + field, 217, mode))).toBe(WORDS);
    }
    for (const align of ['left', 'center', 'right']) {
      expect(text(firstLine(run(WORDS) + field, 217, 15, align))).toBe(WORDS);
    }
    // No U+0020 stands before the field, so nothing can lend: the placeholder lends no space.
    expect(text(firstLine(run('aa') + field, 69))).not.toBe('aa' + EN_SPACES);
  });
}

test('other U+2002 text and other fields keep their line-end behavior', () => {
  // Ordinary U+2002 hangs at the line end, and the U+0020 spaces keep their width.
  const plain = firstLine(run(WORDS) + run(EN_SPACES), 212);
  expect(text(plain)).toBe(WORDS + EN_SPACES);
  expect(startOf(plain, '\u2002') - plain.spans[0]!.box.x).toBeCloseTo(168, 6);
  // A FORMTEXT field without w:ffData (CT_FFData, §17.16.17) is no text form field.
  const withoutData = singleRunField.replace(/<w:ffData>.*<\/w:ffData>/, '');
  expect(withoutData).not.toBe(singleRunField);
  expect(text(firstLine(run(WORDS) + withoutData, 212))).toBe(WORDS);
});

test('punctuation in its own run borrows from the same spaces as the last word', () => {
  // Each line needs 102pt. The three spaces can supply 3pt.
  for (const mark of [';', ',', '.']) {
    const runs = run('aa bb cc dd') + run(mark);
    expect(text(firstLine(runs, 101))).toBe('aa bb cc dd' + mark);
    expect(text(firstLine(runs, 98)).trimEnd()).toBe('aa bb cc');
  }
});
