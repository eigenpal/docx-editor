import { describe, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { extractFragmentPackage } from '../store/clipboard-fragment-extract.ts';
import {
  bodyOf,
  buildPackage,
  loadPackage,
  paragraphIdsUnder,
} from './clipboard-fragment-fixtures.ts';

const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (content: string, properties = ''): string =>
  `<w:sdt><w:sdtPr>${properties}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const cell = (content: string): string =>
  '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
  `<w:tr><w:tc><w:tcPr/><w:p>${content}</w:p></w:tc></w:tr></w:tbl>`;
const mark = (type: string): string => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const field = (result: string): string =>
  mark('begin') +
  '<w:r><w:instrText xml:space="preserve"> REF a </w:instrText></w:r>' +
  mark('separate') +
  result +
  mark('end');
const link = (content: string): string => `<w:hyperlink w:anchor="a">${content}</w:hyperlink>`;

/** What a copy from `start` to `end` holds: `[...]` a control, `{...}` a link, `|` a paragraph. */
function copied(
  paragraphs: readonly string[],
  start: number,
  end: number,
  absent?: RegExp
): string {
  const block = (content: string): string =>
    content.startsWith('<w:tbl>') ? content : `<w:p>${content}</w:p>`;
  const pkg = buildPackage(paragraphs.map(block).join(''));
  const part = pkg.parts.get(pkg.mainDocumentPart)!;
  // The reader adds an empty paragraph after a table that ends the body.
  const paragraphIds = paragraphIdsUnder(bodyOf(part)).filter((id) => !id.endsWith('~end'));
  const result = extractFragmentPackage(pkg, {
    partName: part.name,
    paragraphIds,
    startOffset: start,
    endOffset: end,
    coveredParagraphIds: paragraphIds,
    fullyCoveredBlockIds: [],
    lastMarkCovered: false,
  });
  if (!result.ok) return result.reason;
  const xml = serializeOoxmlPart(loadPackage(result.bytes).parts.get('/word/document.xml')!);
  if (absent) expect(xml).not.toMatch(absent);
  return xml
    .slice(xml.indexOf('<w:body>'))
    .replace(
      /<w:sdtPr>.*?<\/w:sdtPr>|<w:sdtPr\/>|<w:sectPr.*?<\/w:sectPr>|<w:instrText.*?<\/w:instrText>/gs,
      ''
    )
    .replace(/<w:sdt>/g, '[')
    .replace(/<\/w:sdt>/g, ']')
    .replace(/<w:hyperlink[^>]*\/>/g, '{}')
    .replace(/<w:hyperlink[^>]*>/g, '{')
    .replace(/<\/w:hyperlink>/g, '}')
    .replace(/<\/w:p>(?=<w:p[ >])/g, '|')
    .split(/<[^>]*>/)
    .join('');
}

describe('a copy of text beside an inline content control (§17.5.2.31)', () => {
  const long = 'A value that is longer than a prompt';

  test.each([
    ['before a control', [run('Bob') + control(run('Ada'))], 0, 3, 'Bob'],
    ['after a control', [control(run('Ada')) + run('Bob')], 3, 6, 'Bob'],
    ['before a long value', [run('Bob') + control(run(long))], 0, 3, 'Bob'],
    ['between controls', [control(run('Ada')) + run('Bob') + control(run('Eve'))], 3, 6, 'Bob'],
    ['away from a control', [run('Bob and ') + control(run('Ada'))], 0, 3, 'Bob'],
    ['before a nested control', [run('Bob') + control(control(run('Ada')))], 0, 3, 'Bob'],
    ['before a control in a link', [run('Bob') + link(control(run('Ada')))], 0, 3, 'Bob'],
    ['before an empty control', [run('Bob') + control('') + run('x')], 0, 3, 'Bob'],
    [
      'before a placeholder',
      [run('Bob') + control(run('Name'), '<w:showingPlcHdr/><w:text/>')],
      0,
      3,
      'Bob',
    ],
    [
      'across paragraphs',
      [control(run('Ada')) + run('Bob'), run('Eve') + control(run('Ian'))],
      3,
      3,
      'Bob|Eve',
    ],
  ] as const)('%s takes only the text', (_, paragraphs, start, end, expected) => {
    expect(copied(paragraphs, start, end)).toBe(expected);
  });

  test('a control that the range holds whole stays a control', () => {
    const paragraphs = [run('To ') + control(run('Ada')) + run(' and ') + control(run('Eve'))];
    expect(copied(paragraphs, 0, 6)).toBe('To [Ada]');
    expect(copied(paragraphs, 3, 11)).toBe('[Ada] and ');
    expect(copied(paragraphs, 3, 14)).toBe('[Ada] and [Eve]');
    expect(copied([control(run('Ada') + control('')) + run('x')], 0, 3)).toBe('[Ada[]]');
    expect(copied([run('x') + control(control('') + run('Ada'))], 1, 4)).toBe('[[]Ada]');
  });

  test('a control that the range cuts becomes text, also inside another control', () => {
    const nested = [control(run('ab') + control(run('cde')) + control(run('fg')))];
    expect(copied(nested, 1, 7)).toBe('b[cde][fg]');
    expect(copied(nested, 3, 7)).toBe('de[fg]');
    expect(copied(nested, 0, 5)).toBe('ab[cde]');
    expect(copied(nested, 0, 7)).toBe('[ab[cde][fg]]');
    expect(copied([run('x') + link(control(run('abc')))], 0, 3)).toBe('x{ab}');
  });

  test('a control in the result of a copied field stays', () => {
    // A complex field (§17.16.18) is one unit, whatever its result holds.
    const inResult = [field(run('see ') + control(run('res')) + control('')) + run(' tail')];
    expect(copied(inResult, 0, 1)).toBe('see [res][]');
    expect(copied(inResult, 0, 3)).toBe('see [res][] t');
    expect(copied(inResult, 1, 6)).toBe(' tail');
    expect(copied([run('x') + field(control(run('res')))], 0, 1)).toBe('x');
  });

  test('a control beside the range goes from a table cell too', () => {
    const last = [run('x'), cell(run('Bob') + control(run('Ada')))];
    expect(copied(last, 0, 3)).toBe('xBob');
    expect(copied(last, 0, 5)).toBe('xBobAd');
    expect(copied(last, 0, 6)).toBe('xBob[Ada]');
    expect(copied([cell(control(run('Ada')) + run('Bob')), run('x')], 3, 1)).toBe('Bobx');
  });

  test('a smart tag that held only a dropped control goes with it', () => {
    const tag =
      '<w:smartTag w:element="a"><w:smartTagPr><w:attr w:name="n" w:val="v"/></w:smartTagPr>';
    const tagged = [run('Bob') + tag + control(run('Ada')) + '</w:smartTag>'];
    expect(copied(tagged, 0, 3, /<w:smartTag /)).toBe('Bob');
  });
});
