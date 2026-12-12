// `w:wordWrap` off (`CT_OnOff`, ECMA-376 §17.3.1.45) breaks lines at the character level. A
// space is then placed like any other character: one that does not fit opens the next line and
// keeps its advance there. Under a Korean paragraph mark, spaces hang, as with word wrapping.
import { expect, test } from 'bun:test';
import type { ParagraphFragmentRecord } from '../semantic-records.ts';
import type { FieldAwarePiece } from '../field-projection.ts';
import { anchorLineStartsByModelOffset } from '../anchor-line-probe.ts';
import { cjkParagraphBreaks } from '../cjk-paragraph-breaks.ts';
import { resolveCjkTypography } from '../cjk-typography.ts';
import { DEFAULT_RUN_STYLE } from '../run-style.ts';
import {
  fragments,
  KO,
  lines,
  lineStarts,
  measurer,
  OFF,
  paragraph,
} from './character-wrap-support.ts';

/** The line text of every paragraph inside the body's tables. */
function tableLines(body: string): string[] {
  const found: string[] = [];
  const collect = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const record = node as Partial<ParagraphFragmentRecord>;
    if (record.kind === 'paragraph' && Array.isArray(record.lines)) {
      for (const line of record.lines) found.push(line.spans.map((span) => span.text).join(''));
      return;
    }
    for (const value of Object.values(node)) collect(value);
  };
  collect(fragments(body).filter((fragment) => (fragment.kind as string) === 'table'));
  return found;
}

const FILLED = 'abcdefghij klm nop';

test('a space that does not fit opens the next line and keeps its advance', () => {
  expect(lines(paragraph(FILLED))).toEqual([['abcdefghij', ' klm nop']]);
  // Two spaces both move; the line then divides the next word.
  expect(lines(paragraph('abcdefghij  klmnopqrs'))).toEqual([['abcdefghij', '  klmnopqr', 's']]);
  // The space keeps its advance: the word after it starts one character in.
  const second = fragments(paragraph(FILLED))[0]!.lines[1]!;
  expect(second.spans.find((span) => span.text === 'k')!.box.x).toBe(6);
});

test('a space that fits stays at the end of its line', () => {
  expect(lines(paragraph('abcdefghi jklmnop'))).toEqual([['abcdefghi ', 'jklmnop']]);
});

test('spaces at the end of a paragraph open a line of their own', () => {
  expect(lines(paragraph('abcdefghij  '))).toEqual([['abcdefghij', '  ']]);
});

test('a long run of spaces fills lines like any other characters', () => {
  const ten = ' '.repeat(10);
  const spaces = ' '.repeat(25);
  expect(lines(paragraph(`abcdefghij${spaces}`))).toEqual([['abcdefghij', ten, ten, '     ']]);
  expect(lines(paragraph(`abcdefghij${spaces}klm`))).toEqual([
    ['abcdefghij', ten, ten, '     klm'],
  ]);
});

test('fixed-width spaces take room too', () => {
  expect(lines(paragraph('abcdefghij\u2002klm'))).toEqual([['abcdefghij', '\u2002klm']]);
});

test('an ideographic space takes room too', () => {
  expect(lines(paragraph('天地玄黄宇宙洪荒日月　盈昃'))).toEqual([
    ['天地玄黄宇宙洪荒日月', '　盈昃'],
  ]);
});

test('alignment counts the moved space as line content', () => {
  expect(lineStarts(paragraph(FILLED, `${OFF}<w:jc w:val="right"/>`))).toEqual([0, 12]);
  expect(lineStarts(paragraph(FILLED, `${OFF}<w:jc w:val="center"/>`))).toEqual([0, 6]);
});

test('word wrapping and Korean character wrapping still hang line-end spaces', () => {
  // Wrapping by word: the space hangs past the margin and the next line starts at the word.
  expect(lines(paragraph(FILLED, ''))).toEqual([['abcdefghij ', 'klm nop']]);
  expect(lines(paragraph('abcdefghij  '), KO)).toEqual([['abcdefghij  ']]);
  // Korean text keeps Latin words whole, so its spaces hang as they do under word wrapping.
  expect(lines(paragraph(FILLED), KO)).toEqual([['abcdefghij ', 'klm nop']]);
});

test('the paragraph mark, not the run, decides whether spaces hang', () => {
  const JA = '<w:lang w:eastAsia="ja-JP"/>';
  const mixed = (mark: string, runProperties: string) =>
    `<w:p><w:pPr>${OFF}<w:rPr>${mark}</w:rPr></w:pPr>` +
    `<w:r><w:rPr>${runProperties}</w:rPr><w:t xml:space="preserve">${FILLED}</w:t></w:r></w:p>`;
  // A Korean mark over a Japanese run: the space hangs.
  expect(lines(mixed(KO, JA))).toEqual([['abcdefghij ', 'klm nop']]);
  // A Japanese mark over a Korean run: the space takes room.
  expect(lines(mixed(JA, KO))).toEqual([['abcdefghij', ' klm nop']]);
});

test('the anchor probe starts the line at the moved space, as placement does', () => {
  const pieces: FieldAwarePiece[] = [
    {
      text: FILLED,
      start: 0,
      end: FILLED.length,
      props: [],
      style: { ...DEFAULT_RUN_STYLE, fontSizePt: 11 },
    },
  ];
  const probe = (wordWrapOff: boolean) => {
    const typography = resolveCjkTypography(
      wordWrapOff ? [{ localName: 'wordWrap', attributes: { val: '0' } }] : []
    );
    return anchorLineStartsByModelOffset({
      pieces,
      measurer,
      available: 60,
      firstLineOffset: 0,
      anchorStarts: [11],
      equationLayoutOf: () => null,
      typography,
      cjkBreaks: cjkParagraphBreaks(pieces, typography),
    }).get(11);
  };
  // The anchor before "k" lies on a line that opens with the space at offset 10.
  expect(probe(true)).toBe(10);
  expect(probe(false)).toBe(11);
});

test('justified and distributed lines do not widen the moved space', () => {
  // The 12pt "X" does not fit after " ab cd ef", so that line has 6pt to spread.
  const body = (jc: string) =>
    `<w:p><w:pPr>${OFF}<w:jc w:val="${jc}"/></w:pPr>` +
    `<w:r><w:t xml:space="preserve">abcdefghij ab cd ef</w:t></w:r>` +
    `<w:r><w:rPr><w:sz w:val="44"/></w:rPr><w:t>X</w:t></w:r><w:r><w:t>yz</w:t></w:r></w:p>`;
  for (const jc of ['both', 'distribute']) {
    const second = fragments(body(jc))[0]!.lines[1]!;
    expect(second.spans.map((span) => span.text).join('')).toBe(' ab cd ef');
    expect(second.spans[0]!.box.x).toBe(0);
    expect(second.spans.find((span) => span.text === 'a')!.box.x).toBe(6);
  }
});

test('a right-to-left paragraph keeps no room for its end spaces beside the last word', () => {
  expect(lines(paragraph('abcdefghij  ', `${OFF}<w:bidi/>`))).toEqual([['abcdefghij', '  ']]);
});

test('end spaces in a narrow table cell take one line each', () => {
  // A 6pt column holds one character per line.
  const cell =
    `<w:tbl><w:tblPr><w:tblW w:w="120" w:type="dxa"/><w:tblLayout w:type="fixed"/>` +
    `<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>` +
    `</w:tblPr><w:tblGrid><w:gridCol w:w="120"/></w:tblGrid><w:tr><w:tc>` +
    paragraph('abc   ') +
    `</w:tc></w:tr></w:tbl>`;
  expect(tableLines(cell)).toEqual(['a', 'b', 'c', ' ', ' ', ' ']);
});

test('a justified line in compatibility mode 15 does not shrink its spaces to keep a space', () => {
  const body = paragraph('ab cd efgh ij', `${OFF}<w:jc w:val="both"/>`);
  const placed = fragments(body, '', 15)[0]!.lines.map((line) =>
    line.spans.map((span) => span.text).join('')
  );
  expect(placed).toEqual(['ab cd efgh', ' ij']);
});

test('an autofit column keeps its end spaces out of its width, so they wrap', () => {
  const autofit =
    `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblLayout w:type="autofit"/>` +
    `<w:tblCellMar><w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar>` +
    `</w:tblPr><w:tblGrid><w:gridCol w:w="500"/></w:tblGrid><w:tr><w:tc>` +
    `<w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${paragraph('abc      ')}</w:tc></w:tr></w:tbl>`;
  // The column width leaves out the end spaces, as it does where they hang. Placed as text,
  // the six spaces then fill two more lines of the "abc"-wide column.
  expect(tableLines(autofit)).toEqual(['abc', '   ', '   ']);
});

test('a space before a line break that does not fit takes a line of its own', () => {
  const body =
    `<w:p><w:pPr>${OFF}</w:pPr><w:r><w:t xml:space="preserve">abcdefghij </w:t></w:r>` +
    `<w:r><w:br/></w:r><w:r><w:t>klm</w:t></w:r></w:p>`;
  expect(lines(body)[0]!.map((line) => line.replace('\n', ''))).toEqual(['abcdefghij', ' ', 'klm']);
});

test('a no-break space keeps the letter before it and the space after it together', () => {
  // The space after "i\u00a0" does not fit, so the group moves and the line ends at "h".
  expect(lines(paragraph('abcdefghi\u00a0 jk'))).toEqual([['abcdefgh', 'i\u00a0 jk']]);
  // Wrapping by word hangs the space and moves only "jk".
  expect(lines(paragraph('abcdefghi\u00a0 jk', ''))).toEqual([['abcdefghi\u00a0 ', 'jk']]);
});
