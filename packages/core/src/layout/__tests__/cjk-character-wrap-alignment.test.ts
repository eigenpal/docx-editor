// `w:wordWrap` off (`CT_OnOff`, ECMA-376 §17.3.1.45) breaks lines at the character level. The
// spaces that end a line are then content: right and centered alignment counts them, and the
// caret and hit tests read the same aligned geometry. A field result divides at the margin like
// other text. Wrapping by word and a Korean paragraph mark keep hanging line-end spaces.
import { expect, test } from 'bun:test';
import { caretAt, hitTestSemantic } from '@docx-editor.dev/core/layout';
import { emptyPendingLine, frozenLine } from '../pending-line.ts';
import {
  fragments,
  KO,
  layoutOf,
  lines,
  lineStarts,
  OFF,
  paragraph,
} from './character-wrap-support.ts';

const right = (wrap = OFF) => `${wrap}<w:jc w:val="right"/>`;
const center = (wrap = OFF) => `${wrap}<w:jc w:val="center"/>`;
// Nine letters and a space fill the 60pt line; "klm" wraps.
const FITTING = 'abcdefghi klm';
// Document defaults that select an East Asian face keep East Asian justification on.
const EAST_ASIAN = '<w:rFonts w:eastAsia="SimSun"/>';

test('right and centered lines count a line-end space that fits', () => {
  expect(lines(paragraph(FITTING, right()))).toEqual([['abcdefghi ', 'klm']]);
  expect(lineStarts(paragraph(FITTING, right()))).toEqual([0, 42]);
  expect(lineStarts(paragraph(FITTING, center()))).toEqual([0, 21]);
});

test('word wrapping and a Korean paragraph mark still hang the line-end space', () => {
  expect(lineStarts(paragraph(FITTING, right('')))).toEqual([6, 42]);
  expect(lineStarts(paragraph(FITTING, center('')))).toEqual([3, 21]);
  expect(lineStarts(paragraph(FITTING, right()), KO)).toEqual([6, 42]);
});

test('a line that holds only spaces aligns all of them', () => {
  // Ten letters fill line 1; twelve spaces fill line 2 and open line 3, where "x" follows.
  const body = (pPr: string) => paragraph(`abcdefghij${' '.repeat(12)}x`, pPr);
  expect(lines(body(right()))).toEqual([['abcdefghij', ' '.repeat(10), '  x']]);
  expect(lineStarts(body(right()))).toEqual([0, 0, 42]);
  expect(lineStarts(body(center()))).toEqual([0, 0, 21]);
});

test('a right-to-left line counts its line-end space', () => {
  expect(lineStarts(paragraph(FITTING, `${OFF}<w:bidi/>`))[0]).toBe(0);
  expect(lineStarts(paragraph(FITTING, '<w:bidi/>'))[0]).toBe(6);
});

test('the caret and hit tests use the aligned line', () => {
  const layout = layoutOf(paragraph(FITTING, right()));
  const fragment = layout.pages[0]!.fragments[0]!;
  if (fragment.kind !== 'paragraph') throw new Error('expected a paragraph');
  const [first] = fragment.lines;
  const a = first!.spans.find((span) => span.text.startsWith('a'))!;
  // Line 1 starts where a left-aligned line does, because the space after "i" fills it.
  const caret = caretAt(layout, { paragraphId: fragment.paragraphId, offset: 0 })!;
  const left = layoutOf(paragraph(FITTING));
  const leftFragment = left.pages[0]!.fragments[0]!;
  if (leftFragment.kind !== 'paragraph') throw new Error('expected a paragraph');
  expect(caret.x).toBeCloseTo(
    caretAt(left, { paragraphId: leftFragment.paragraphId, offset: 0 })!.x,
    6
  );
  expect(caret.x).toBeCloseTo(a.box.x, 6);
  expect(caret.lineId).toBe(first!.id);
  const hit = hitTestSemantic(layout, { x: a.box.x + 1, y: caret.y + caret.height / 2 })!;
  expect(hit.position.offset).toBe(0);
  const end = caretAt(layout, { paragraphId: fragment.paragraphId, offset: 9 })!;
  expect(end.x).toBeCloseTo(a.box.x + 54, 6);
});

const field = (pPr: string, text: string) =>
  `<w:p><w:pPr>${pPr}</w:pPr><w:r><w:t xml:space="preserve">ab </w:t></w:r>` +
  `<w:fldSimple w:instr=" MERGEFIELD Name "><w:r><w:t xml:space="preserve">${text}</w:t></w:r>` +
  `</w:fldSimple></w:p>`;
const complexField = (text: string) =>
  `<w:p><w:pPr>${OFF}</w:pPr><w:r><w:t xml:space="preserve">ab </w:t></w:r>` +
  `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
  `<w:r><w:instrText xml:space="preserve"> MERGEFIELD Name </w:instrText></w:r>` +
  `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
const RESULT = 'cdefghijkl mnopq';

test('a field result divides at the margin when lines break at characters', () => {
  expect(lines(field(OFF, RESULT))).toEqual([['ab cdefghi', 'jkl mnopq']]);
  expect(lines(complexField(RESULT))).toEqual([['ab cdefghi', 'jkl mnopq']]);
  // Wrapping by word keeps the result's words whole.
  expect(lines(field('', RESULT))).toEqual([['ab ', 'cdefghijkl ', 'mnopq']]);
  // A Korean paragraph mark keeps them whole too.
  expect(lines(field(OFF, RESULT), KO)).toEqual([['ab ', 'cdefghijkl ', 'mnopq']]);
});

test('a divided field result adds one span per cut, not one per character', () => {
  const placed = fragments(field(OFF, RESULT))[0]!.lines.map(
    (line) => line.spans.filter((span) => span.projected).length
  );
  expect(placed).toEqual([1, 2]);
});

test('a divided field result keeps kinsoku and moves a space that does not fit', () => {
  const ja = (result: string) =>
    `<w:p><w:pPr>${OFF}</w:pPr><w:r><w:t>天地玄黄宇宙洪荒日</w:t></w:r>` +
    `<w:fldSimple w:instr=" MERGEFIELD Name "><w:r><w:t>${result}</w:t></w:r></w:fldSimple></w:p>`;
  // "。" may not start a line, so "月" moves down with it.
  expect(lines(ja('月。盈'))).toEqual([['天地玄黄宇宙洪荒日', '月。盈']]);
  // Without kinsoku, the cut falls at the margin.
  expect(lines(ja('月。盈').replace(OFF, `${OFF}<w:kinsoku w:val="0"/>`))).toEqual([
    ['天地玄黄宇宙洪荒日月', '。盈'],
  ]);
  // A space after a result that fills the line opens the next line.
  expect(lines(field(OFF, 'cdefghi jk'))).toEqual([['ab cdefghi', ' jk']]);
});

test('a justified or distributed line spreads its slack over every character and end space', () => {
  // A 24pt "X" does not fit after "ab cd" and two spaces, so the line ends in spaces.
  const body = (jc: string, size = 88, spaces = 2) =>
    `<w:p><w:pPr>${OFF}<w:jc w:val="${jc}"/></w:pPr>` +
    `<w:r><w:t xml:space="preserve">ab cd${' '.repeat(spaces)}</w:t></w:r>` +
    `<w:r><w:rPr><w:sz w:val="${size}"/></w:rPr><w:t>X</w:t></w:r><w:r><w:t>yz</w:t></w:r></w:p>`;
  const starts = (xml: string, defaults = EAST_ASIAN) =>
    fragments(xml, defaults)[0]!.lines[0]!.spans.map((span) => Math.round(span.box.x * 100) / 100);
  // 18pt of slack: each space but the last takes 2.7pt first, and every gap takes 2.1pt more.
  // The gap before a space widens that space, so the space starts where the letter ends.
  expect(starts(body('both'))).toEqual([0, 8.1, 14.1, 27, 35.1, 41.1, 54]);
  // The last end space reaches the margin.
  const last = fragments(body('distribute'), EAST_ASIAN)[0]!.lines[0]!.spans.at(-1)!;
  expect(last.box.x + last.box.width).toBe(60);
  // Without East Asian defaults a justified line stretches its inner space, and its end spaces
  // hang as under word wrapping; a distributed line still spreads every character.
  expect(starts(body('both'), '').slice(0, 5)).toEqual([0, 6, 12, 48, 54]);
  expect(starts(body('distribute'), '')).toEqual(starts(body('distribute')));
  // With less slack than the spaces can take, only the spaces open.
  expect(starts(body('both', 44, 4))).toEqual([0, 6, 12, 19.5, 25.5, 31.5, 39, 46.5, 54]);
});

test('the caret and hit tests follow the gaps of a spread line', () => {
  const layout = layoutOf(
    `<w:p><w:pPr>${OFF}<w:jc w:val="both"/></w:pPr>` +
      `<w:r><w:t xml:space="preserve">ab cd  </w:t></w:r>` +
      `<w:r><w:rPr><w:sz w:val="88"/></w:rPr><w:t>X</w:t></w:r></w:p>`,
    EAST_ASIAN
  );
  const fragment = layout.pages[0]!.fragments[0]!;
  if (fragment.kind !== 'paragraph') throw new Error('expected a paragraph');
  const spans = fragment.lines[0]!.spans;
  // Each character keeps its own caret position: "b" and "c" moved with the gaps before them.
  for (const [offset, text] of [
    [1, 'b'],
    [3, 'c'],
  ] as const) {
    const span = spans.find((candidate) => candidate.text === text)!;
    expect(span.box.x).toBeGreaterThan(6 * offset);
    const caret = caretAt(layout, { paragraphId: fragment.paragraphId, offset })!;
    expect(caret.x).toBeCloseTo(span.box.x, 6);
    const hit = hitTestSemantic(layout, { x: span.box.x + 1, y: caret.y + caret.height / 2 })!;
    expect(hit.position.offset).toBe(offset);
  }
});

test('a kerned run keeps its letters together when its line spreads to its end spaces', () => {
  // Pair kerning (`w:kern`, CT_HpsMeasure, §17.3.2.19): only the spaces take the slack.
  const body =
    `<w:p><w:pPr>${OFF}<w:jc w:val="distribute"/></w:pPr>` +
    `<w:r><w:rPr><w:kern w:val="2"/></w:rPr><w:t xml:space="preserve">ab cd  </w:t></w:r>` +
    `<w:r><w:rPr><w:sz w:val="88"/></w:rPr><w:t>X</w:t></w:r></w:p>`;
  // Compatibility mode 15 applies pair kerning.
  const spans = fragments(body, EAST_ASIAN, 15)[0]!.lines[0]!.spans;
  const x = (text: string) => spans.find((span) => span.text === text)!.box.x;
  expect(x('b') - x('a')).toBeCloseTo(6, 6);
  expect(x('d') - x('c')).toBeCloseTo(6, 6);
  // 18pt of slack over the two spaces before the last character: 9pt each.
  expect(x('c')).toBeCloseTo(27, 6);
});

test('a frozen line keeps its character-break flags', () => {
  const typography = {
    characterWrap: true,
    settings: { sourceEastAsianFont: true },
  } as const;
  const line = frozenLine(emptyPendingLine(0, typography));
  expect(line.spacesAreContent).toBe(true);
  expect(line.spreadsCharacterGaps).toBe(true);
  const korean = frozenLine(emptyPendingLine(0, { ...typography, koreanWordWrap: true }));
  expect(korean.spacesAreContent).toBeUndefined();
  expect(korean.spreadsCharacterGaps).toBeUndefined();
});

test('a fitted group keeps its stated width when its line spreads to its end spaces', () => {
  // A 24pt "X" wraps, so the line ends in spaces.
  // `w:fitText` (CT_FitText, ECMA-376 §17.3.2.14) sets "a b" and "c d" in one 30pt group.
  const fit = '<w:fitText w:val="600" w:id="5"/>';
  const body =
    `<w:p><w:pPr>${OFF}<w:jc w:val="both"/></w:pPr>` +
    `<w:r><w:rPr>${fit}</w:rPr><w:t xml:space="preserve">a b</w:t></w:r>` +
    `<w:r><w:rPr>${fit}</w:rPr><w:t xml:space="preserve">c d</w:t></w:r>` +
    `<w:r><w:t xml:space="preserve">  </w:t></w:r>` +
    `<w:r><w:rPr><w:sz w:val="88"/></w:rPr><w:t>X</w:t></w:r></w:p>`;
  const spans = fragments(body, EAST_ASIAN)[0]!.lines[0]!.spans;
  const group = spans.filter((span) => /[a-d]/u.test(span.text));
  const right = Math.max(...group.map((span) => span.box.x + span.box.width));
  expect(right - group[0]!.box.x).toBeCloseTo(30, 6);
});

test('a right-to-left line keeps its letters joined when it spreads to its end spaces', () => {
  // A 24pt "X" does not fit after the Arabic words and two spaces, so the line ends in spaces.
  const body = (jc: string) =>
    `<w:p><w:pPr>${OFF}<w:bidi/><w:jc w:val="${jc}"/></w:pPr>` +
    `<w:r><w:rPr><w:rtl/></w:rPr><w:t xml:space="preserve">بيت سلم  </w:t></w:r>` +
    `<w:r><w:rPr><w:sz w:val="88"/><w:szCs w:val="88"/></w:rPr><w:t>X</w:t></w:r></w:p>`;
  for (const jc of ['both', 'distribute']) {
    const spans = fragments(body(jc), EAST_ASIAN)[0]!.lines[0]!.spans;
    // The letters keep their natural advance: only the space between the words and the end
    // spaces take the slack, so no gap opens inside a joined word.
    const letters = spans.filter((span) => span.text.trim() !== '');
    const natural = fragments(body('left'), EAST_ASIAN)[0]!.lines[0]!.spans.filter(
      (span) => span.text.trim() !== ''
    );
    letters.forEach((span, index) =>
      expect(span.box.width).toBeCloseTo(natural[index]!.box.width, 6)
    );
    const last = [...spans].sort((a, b) => a.box.x - b.box.x).at(-1)!;
    expect(last.box.x + last.box.width).toBeCloseTo(60, 6);
  }
});

test('a right-to-left last line that ends in spaces stays inside the margins', () => {
  // Twelve letters: eleven fill the first line, and "מ" and two spaces end the paragraph.
  const body = (jc: string) =>
    `<w:p><w:pPr>${OFF}<w:bidi/><w:jc w:val="${jc}"/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr>` +
    `<w:t xml:space="preserve">אבגדהוזחטיכמ  </w:t></w:r></w:p>`;
  // A justified last line is set flush right with its spaces: "מ" at the margin, spaces after.
  const justified = fragments(body('both'))[0]!.lines[1]!.spans;
  const letter = justified.find((span) => span.text === 'מ')!;
  expect(letter.box.x + letter.box.width).toBeCloseTo(60, 6);
  const width = justified.reduce((sum, span) => sum + span.box.width, 0);
  expect(Math.min(...justified.map((span) => span.box.x))).toBeCloseTo(60 - width, 6);
  // A distributed last line spreads its spaces across the line, from the left margin.
  const distributed = fragments(body('distribute'))[0]!.lines[1]!.spans;
  const edges = distributed.map((span) => [span.box.x, span.box.x + span.box.width]);
  expect(Math.min(...edges.map(([left]) => left!))).toBe(0);
  expect(Math.max(...edges.map(([, right]) => right!))).toBeCloseTo(60, 6);
});

test('a distributed line that its spaces fill is not spread', () => {
  const body = `<w:p><w:pPr>${OFF}<w:jc w:val="distribute"/></w:pPr><w:r><w:t xml:space="preserve">ab${' '.repeat(12)}cd</w:t></w:r></w:p>`;
  const first = fragments(body)[0]!.lines[0]!;
  expect(first.spans.map((span) => span.box.x).slice(0, 2)).toEqual([0, 6]);
});
