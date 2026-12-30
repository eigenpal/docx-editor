// The navigation outline and table of contents rows (TOC field, ECMA-376 Part 1, 17.16.5.68)
// read a heading as a person does: the saved result of a field (17.16.18), and nothing for a
// note reference, a picture, or text inside `w:del` (17.13.5.14) and `w:moveFrom` (17.13.5.22).
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';

import { createDocxEditor } from '../docx-editor.ts';
import { docx } from './toc-refresh-fixtures.ts';

const r = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content: string) => `<w:p>${content}</w:p>`;
const heading = (content: string) => p(`<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${content}`);
const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const code = (text: string) => `<w:r><w:instrText xml:space="preserve">${text}</w:instrText></w:r>`;
const field = (instruction: string, result: string) =>
  char('begin') + code(instruction) + char('separate') + result + char('end');
const TOC =
  p(char('begin') + code('TOC \\o &quot;1-1&quot; \\h') + char('separate')) +
  p(`<w:pPr><w:pStyle w:val="TOC1"/></w:pPr>${r('Old row')}<w:r><w:tab/></w:r>${r('9')}`) +
  p(char('end'));
const BY = 'w:author="A" w:date="2026-01-01T00:00:00Z"';
const deleted = (text: string, id = 70) =>
  `<w:del w:id="${id}" ${BY}><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;

/** The text of each result row, without its page number. */
function rowTexts(xml: string): string[] {
  return [
    ...xml.matchAll(/<w:p(?: [^>]*)?>(?:(?!<\/w:p>).)*w:val="TOC1"(?:(?!<\/w:p>).)*<\/w:p>/gs),
  ]
    .map((match) => match[0].split(/<w:tab\/>|<w:ptab /)[0]!)
    .map((row) => [...row.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((t) => t[1]).join(''));
}

async function read(body: string, fieldResults: 'atomic' | 'editable' = 'atomic') {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, fieldResults });
  editor.load(docx(TOC + body + p(r('Body'))));
  const outline = editor.getOutline().map((entry) => entry.text);
  expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  editor.destroy();
  container.remove();
  return { outline, rows: rowTexts(xml), xml };
}

const SEQ = ' SEQ Chapter \\* ARABIC ';
const cases: [name: string, heading: string, text: string][] = [
  ['a number field', r('Chapter ') + field(SEQ, r('4')) + r('. Scope'), 'Chapter 4. Scope'],
  [
    'a simple field',
    r('Chapter ') + `<w:fldSimple w:instr="${SEQ}">${r('4')}</w:fldSimple>` + r('. Scope'),
    'Chapter 4. Scope',
  ],
  ['a field without a saved result', r('Scope') + field(SEQ, ''), 'Scope'],
  [
    'a field result with several runs',
    r('See ') + field(' REF part ', r('Part ') + r('two')) + r(' again'),
    'See Part two again',
  ],
  [
    'note references',
    r('Scope') +
      '<w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r>' +
      r(' and terms'),
    'Scope and terms',
  ],
  ['a tracked deletion', r('Old') + deleted(' and wrong') + r(' scope'), 'Old scope'],
  [
    'a tracked move',
    `<w:moveFrom w:id="71" ${BY}>${r('Moved ')}</w:moveFrom>${r('Scope')}` +
      `<w:moveTo w:id="72" ${BY}>${r(' moved')}</w:moveTo>`,
    'Scope moved',
  ],
  [
    'a deletion inside a tracked insertion',
    r('Scope') + `<w:ins w:id="73" ${BY}>${r(' kept')}${deleted(' gone', 74)}</w:ins>`,
    'Scope kept',
  ],
  [
    'a deletion inside a field result',
    r('Part ') + field(SEQ, deleted('3') + `<w:ins w:id="75" ${BY}>${r('4')}</w:ins>`),
    'Part 4',
  ],
];

for (const fieldResults of ['atomic', 'editable'] as const) {
  describe(`a heading with ${fieldResults} field results`, () => {
    for (const [name, content, text] of cases) {
      test(name, async () => {
        const { outline, rows } = await read(heading(content), fieldResults);
        expect(rows).toEqual([text]);
        expect(outline).toEqual([text]);
      });
    }
  });
}

test('a heading with only deleted text has no entry', async () => {
  const { outline, rows } = await read(heading(deleted('Gone')) + heading(r('Kept')));
  expect(outline).toEqual(['Kept']);
  expect(rows).toEqual(['Kept']);
});

test('a symbol keeps its place beside a field and a deletion', async () => {
  const symbol = '<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>';
  const { rows, xml } = await read(
    heading(r('Part ') + field(SEQ, r('4')) + deleted(' old') + symbol + r(' done'))
  );
  expect(rows).toEqual(['Part 4 done']);
  expect(xml.slice(0, xml.indexOf('"Heading1"'))).toMatch(/Part 4<\/w:t><w:sym [^>]*F0FC/);
});
