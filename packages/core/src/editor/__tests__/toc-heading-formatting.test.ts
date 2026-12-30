// A table of contents row keeps the character formatting applied directly to its heading's runs
// (`w:rPr`, CT_RPr, ECMA-376 Part 1, 17.3.2.28) and leaves the heading style's own look out.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { docx } from './toc-refresh-fixtures.ts';

const r = (text: string, properties = '') =>
  `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (content: string) => `<w:p>${content}</w:p>`;
const heading = (content: string) => p(`<w:pPr><w:pStyle w:val="Heading1"/></w:pPr>${content}`);
const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const code = (text: string) => `<w:r><w:instrText xml:space="preserve">${text}</w:instrText></w:r>`;
const OUTLINE_TOC = 'TOC \\o &quot;1-1&quot; \\h';
const toc = (instruction = OUTLINE_TOC) =>
  p(char('begin') + code(instruction) + char('separate')) +
  p(`<w:pPr><w:pStyle w:val="TOC1"/></w:pPr>${r('Old row')}<w:r><w:tab/></w:r>${r('9')}`) +
  p(char('end'));

function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container });
  editor.load(bytes);
  return {
    editor,
    close: () => {
      editor.destroy();
      container.remove();
    },
  };
}
const savedXml = async (editor: DocxEditorInstance) =>
  strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);

const spansOf = (editor: DocxEditorInstance) =>
  editor
    .surface!.layout()
    .pages.flatMap((page) => page.fragments)
    .flatMap((fragment) => (fragment.kind === 'paragraph' ? fragment.lines : []))
    .flatMap((line) => line.spans);

/** Each row as its runs before the page number: `text`, or `text{properties}`. */
function rows(xml: string): string[] {
  return [
    ...xml.matchAll(/<w:p(?: [^>]*)?>(?:(?!<\/w:p>).)*w:val="TOC1"(?:(?!<\/w:p>).)*<\/w:p>/gs),
  ]
    .map((match) => match[0].split(/<w:tab\/>|<w:ptab /)[0]!)
    .map((row) =>
      [...row.matchAll(/<w:r(?: [^>]*)?>(.*?)(?:<\/w:r>|$)/gs)]
        .map(([, run]) => {
          const text = [
            ...run!.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>|<w:(sym|noBreakHyphen)\b/g),
          ]
            .map((found) => found[1] ?? `<${found[2]}>`)
            .join('');
          const properties = /<w:rPr>(.*?)<\/w:rPr>/s.exec(run!)?.[1];
          return text && (properties ? `${text}{${properties}}` : text);
        })
        .filter(Boolean)
        .join('|')
    );
}

const NS_W = 'xmlns:n="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

async function refreshed(content: string): Promise<string[]> {
  const { editor, close } = mount(docx(toc() + heading(content) + p(r('Body'))));
  expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  const result = rows(await savedXml(editor));
  close();
  return result;
}

describe('direct formatting that a row keeps', () => {
  const cases: [name: string, heading: string, row: string][] = [
    [
      'bold label',
      r('Chapter 3.', '<w:b/>') + r(' Direct label'),
      'Chapter 3.{<w:b/>}| Direct label',
    ],
    ['italic word', r('One ') + r('italic', '<w:i/>') + r(' word'), 'One |italic{<w:i/>}| word'],
    [
      'superscript',
      r('E = mc') + r('2', '<w:vertAlign w:val="superscript"/>'),
      'E = mc|2{<w:vertAlign w:val="superscript"/>}',
    ],
    ['bold turned off', r('Not', '<w:b w:val="0"/>') + r(' bold'), 'Not{<w:b w:val="0"/>}| bold'],
    [
      'the whole heading',
      r('All', '<w:i/>') + r(' of it', '<w:i/><w:sz w:val="40"/>'),
      'All of it{<w:i/>}',
    ],
    [
      'font, case, strike, spacing, scale, position, and hidden text',
      r(
        'Many',
        '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:smallCaps/><w:strike/><w:vanish/><w:spacing w:val="20"/><w:w w:val="90"/><w:position w:val="4"/>'
      ) + r(' plain'),
      'Many{<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:smallCaps/><w:strike/><w:vanish/><w:spacing w:val="20"/><w:w w:val="90"/><w:position w:val="4"/>}| plain',
    ],
  ];
  for (const [name, content, row] of cases) {
    test(name, async () => expect(await refreshed(content)).toEqual([row]));
  }

  // A `w:rtl` or `w:cs` run is bold from `w:bCs` alone, so the row needs the marker too.
  for (const marker of ['rtl', 'cs']) {
    for (const [properties, bold] of [
      ['<w:b/>', false],
      ['<w:bCs/>', true],
    ] as const) {
      test(`${properties} in a w:${marker} run`, async () => {
        const all = `${properties}<w:${marker}/>`;
        const { editor, close } = mount(docx(toc() + heading(r('\u05d0\u05d1', all) + r(' x'))));
        expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
        expect(rows(await savedXml(editor))).toEqual([`\u05d0\u05d1{${all}}| x`]);
        const painted = spansOf(editor).filter((span) => span.text.includes('\u05d0'));
        expect(painted.map((span) => span.style.bold)).toEqual([bold, bold]);
        close();
      });
    }
  }
});

describe('a row takes only the properties themselves', () => {
  const cases: [name: string, heading: string][] = [
    [
      'not an attribute from a namespace that the heading declares',
      `<w:r xmlns:x="urn:x"><w:rPr><w:b x:y="1"/></w:rPr><w:t>Bold</w:t></w:r>`,
    ],
    [
      'not a prefix that the heading declares',
      `<n:r ${NS_W}><n:rPr><n:b/></n:rPr><n:t>Bold</n:t></n:r>`,
    ],
    [
      'not a tracked formatting change',
      r('Bold', '<w:b/><w:rPrChange w:id="8" w:author="A"><w:rPr><w:i/></w:rPr></w:rPrChange>'),
    ],
  ];
  for (const [name, content] of cases) {
    test(name, async () =>
      expect(await refreshed(content + r(' end'))).toEqual(['Bold{<w:b/>}| end'])
    );
  }
});

test('size, color, underline, highlight, and character styles stay out of a row', async () => {
  const properties =
    '<w:rStyle w:val="Other"/><w:color w:val="FF0000"/><w:sz w:val="40"/><w:highlight w:val="yellow"/><w:u w:val="single"/>';
  expect(await refreshed(r('Red', properties) + r(' text'))).toEqual(['Red text']);
});

describe('formatting stays on its own characters', () => {
  const cases: [name: string, heading: string, row: string][] = [
    [
      'around collapsed and trimmed whitespace',
      r('  ') + r('A  ', '<w:b/>') + '<w:r><w:tab/></w:r>' + r(' b ') + r('c', '<w:i/>') + r('  '),
      'A {<w:b/>}|b |c{<w:i/>}',
    ],
    [
      'around hyphens',
      `<w:r><w:t>re</w:t><w:softHyphen/><w:t>print</w:t><w:noBreakHyphen/></w:r>` +
        r('x', '<w:b/>'),
      'reprint<noBreakHyphen>|x{<w:b/>}',
    ],
    [
      'around symbols',
      '<w:r><w:rPr><w:b/></w:rPr><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>' +
        r(' Done (') +
        r('ok', '<w:i/>') +
        '<w:r><w:sym w:font="Wingdings" w:char="F0FB"/></w:r>' +
        r(')'),
      '<sym>{<w:b/>}| Done (|ok{<w:i/>}|<sym>)',
    ],
    [
      'inside links and tracked insertions',
      `<w:hyperlink w:anchor="x">${r('Link', '<w:i/>')}</w:hyperlink>` +
        `<w:ins w:id="7" w:author="A" w:date="2026-01-01T00:00:00Z">${r(' new', '<w:b/>')}</w:ins>` +
        r(' end'),
      'Link{<w:i/>}| new{<w:b/>}| end',
    ],
    [
      'with adjacent runs of the same formatting joined',
      r('Same', '<w:b/>') + r(' run', '<w:b/>') + r('!'),
      'Same run{<w:b/>}|!',
    ],
  ];
  for (const [name, content, row] of cases) {
    test(name, async () => expect(await refreshed(content)).toEqual([row]));
  }

  test('in a heading cut at the entry bound after its spaces collapse', async () => {
    const long = r('Lead', '<w:b/>') + r('     ') + r('w'.repeat(5000));
    expect(await refreshed(long)).toEqual([`Lead{<w:b/>}| ${'w'.repeat(4096 - 9)}`]);
  });

  const seq = (result: string) =>
    char('begin') + code(' SEQ Chapter ') + char('separate') + result + char('end');
  test('in and after a field result', async () => {
    const content = r('Chapter ') + seq(r('4', '<w:b/>')) + r('. ') + r('Title', '<w:i/>');
    expect(await refreshed(content)).toEqual(['Chapter |4{<w:b/>}|. |Title{<w:i/>}']);
  });

  test('beside a tracked deletion', async () => {
    const gone =
      '<w:del w:id="9" w:author="A" w:date="2026-01-01T00:00:00Z"><w:r><w:rPr><w:b/></w:rPr>' +
      '<w:delText xml:space="preserve">old </w:delText></w:r></w:del>';
    expect(await refreshed(r('The ') + gone + r('title', '<w:i/>'))).toEqual([
      'The |title{<w:i/>}',
    ]);
  });
});

describe('hidden text (w:vanish, ECMA-376 Part 1, 17.3.2.41)', () => {
  const hidden = heading(r('Secret', '<w:vanish/>') + r(' ') + r('note', '<w:vanish/>'));
  const shown = heading(r('Shown') + r(' aside', '<w:vanish/>'));

  test('a heading with only hidden text has no row', async () => {
    const { editor, close } = mount(docx(toc() + hidden + shown + p(r('Body'))));
    expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
    expect(rows(await savedXml(editor))).toEqual(['Shown| aside{<w:vanish/>}']);
    close();
  });

  test('hidden text that is turned off keeps its row', async () => {
    expect(await refreshed(r('Shown', '<w:vanish w:val="0"/>'))).toEqual([
      'Shown{<w:vanish w:val="0"/>}',
    ]);
  });

  test('a table of contents over only hidden headings updates to no rows', async () => {
    const { editor, close } = mount(docx(toc() + hidden + p(r('Body'))));
    expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
    expect(rows(await savedXml(editor)).filter(Boolean)).toEqual([]);
    close();
  });
});

test('an entry field with its own text takes nothing from the paragraph', async () => {
  const entry = char('begin') + code('TC &quot;Other title&quot; \\l 1') + char('end');
  const { editor, close } = mount(docx(toc('TOC \\f \\h') + p(r('Source', '<w:b/>') + entry)));
  expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  expect(rows(await savedXml(editor))).toEqual(['Other title']);
  close();
});

test('an inserted table of contents keeps formatting, and undo and redo restore it', async () => {
  const { editor, close } = mount(docx(heading(r('A ') + r('title', '<w:i/>')) + p(r('Body'))));
  expect(editor.exec({ type: 'insertToc' })).toEqual({ ok: true, changed: true });
  const inserted = rows(await savedXml(editor));
  expect(inserted).toEqual(['A |title{<w:i/>}']);
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(rows(await savedXml(editor))).toEqual([]);
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(rows(await savedXml(editor))).toEqual(inserted);
  close();
});

test('a page number update keeps a formatted row and its number stays plain', async () => {
  const content = r('Part ') + r('7', '<w:b/>');
  const { editor, close } = mount(docx(toc() + heading(content) + p(r('Body'))));
  expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  const before = await savedXml(editor);
  expect(rows(before)).toEqual(['Part |7{<w:b/>}']);
  expect(before).toContain('<w:r><w:t>1</w:t></w:r>');

  // Move the heading to page 2 in the saved file, then update only the numbers.
  const files = unzipSync(new Uint8Array(await editor.save()));
  close();
  files['word/document.xml'] = strToU8(
    before.replace('<w:pStyle w:val="Heading1"/>', '$&<w:pageBreakBefore/>')
  );
  const reopened = mount(zipSync(files));
  expect(reopened.editor.exec({ type: 'refreshToc', mode: 'pageNumbers' })).toEqual({
    ok: true,
    changed: true,
  });
  const after = await savedXml(reopened.editor);
  expect(rows(after)).toEqual(['Part |7{<w:b/>}']);
  expect(after).toContain('<w:r><w:t>2</w:t></w:r>');
  reopened.close();
});

test('the row paints the formatting', () => {
  const { editor, close } = mount(docx(toc() + heading(r('A ') + r('title', '<w:i/>'))));
  expect(editor.exec({ type: 'refreshToc' })).toEqual({ ok: true, changed: true });
  const spans = spansOf(editor);
  const first = (text: string) => spans.find((span) => span.text.trim() === text)!;
  expect(first('title').style.italic).toBe(true);
  expect(first('A').style.italic).toBe(false);
  close();
});
