// Several content controls show one stored value (`w:dataBinding`, ECMA-376 Part 1, §17.5.2.6).
// When the value is empty, each control shows its placeholder (§17.5.2.25). The paragraph, the
// table cell or the table row that the control holds stays.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';

const OPENXML = 'http://schemas.openxmlformats.org';
const W = `${OPENXML}/wordprocessingml/2006/main`;
const R = `${OPENXML}/officeDocument/2006/relationships`;
const REL = `${OPENXML}/package/2006/relationships`;
const CORE = `${OPENXML}/package/2006/metadata/core-properties`;
const DC = 'http://purl.org/dc/elements/1.1/';
const WML_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
/** The store id that names the core properties part. */
const CORE_STORE = '{6C3C8BC8-F283-45AE-878A-BAB7291924A1}';

const PROMPT = '[Document title]';
const PARAGRAPH = '<w:pPr><w:jc w:val="center"/></w:pPr>';

function control(content: string, placeholder = 'TitlePrompt'): string {
  return (
    `<w:sdt><w:sdtPr><w:placeholder><w:docPart w:val="${placeholder}"/></w:placeholder>` +
    `<w:dataBinding w:prefixMappings="xmlns:c='${CORE}' xmlns:d='${DC}'"` +
    ` w:xpath="/c:coreProperties[1]/d:title[1]" w:storeItemID="${CORE_STORE}"/><w:text/></w:sdtPr>` +
    `<w:sdtContent>${content}</w:sdtContent></w:sdt>`
  );
}

const run = (text: string, properties = '<w:b/>') =>
  `<w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r>`;
const paragraph = (inner: string) => `<w:p>${PARAGRAPH}${inner}</w:p>`;
const cell = (inner: string) =>
  `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="4000"/></w:tcPr>${inner}</w:tc>`;
const table = (rows: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>${rows}</w:tbl><w:p/>`;
const row = (cells: string) => `<w:tr>${cells}</w:tr>`;
const side = cell(paragraph(run('Side')));

/** A bound control around each kind of content a control can hold. */
const shapes: Record<string, (value: string) => string> = {
  runs: (value) => paragraph(control(run(value))),
  'a paragraph': (value) => control(paragraph(run(value))),
  'a table cell': (value) => table(row(control(cell(paragraph(run(value)))) + side)),
  'a table row': (value) => table(control(row(cell(paragraph(run(value))) + side))),
};

const relationships = (entries: string) =>
  strToU8(`<Relationships xmlns="${REL}">${entries}</Relationships>`);
const override = (part: string, type: string) =>
  `<Override PartName="${part}" ContentType="${type}"/>`;

function docx(title: string, body: string, header: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${OPENXML}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        override('/word/document.xml', `${WML_TYPE}.document.main+xml`) +
        override('/word/header1.xml', `${WML_TYPE}.header+xml`) +
        override('/word/glossary/document.xml', `${WML_TYPE}.document.glossary+xml`) +
        override(
          '/docProps/core.xml',
          'application/vnd.openxmlformats-package.core-properties+xml'
        ) +
        '</Types>'
    ),
    '_rels/.rels': relationships(
      `<Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/>` +
        `<Relationship Id="rId2" Type="${REL}/metadata/core-properties" Target="docProps/core.xml"/>`
    ),
    'docProps/core.xml': strToU8(
      `<c:coreProperties xmlns:c="${CORE}" xmlns:d="${DC}"><d:title>${title}</d:title></c:coreProperties>`
    ),
    'word/_rels/document.xml.rels': relationships(
      `<Relationship Id="rId1" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rId2" Type="${R}/glossaryDocument" Target="glossary/document.xml"/>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}` +
        '<w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr></w:body></w:document>'
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}">${header}</w:hdr>`),
    'word/glossary/document.xml': strToU8(
      `<w:glossaryDocument xmlns:w="${W}"><w:docParts><w:docPart><w:docPartPr><w:name w:val="TitlePrompt"/>` +
        '<w:category><w:name w:val="General"/><w:gallery w:val="placeholder"/></w:category></w:docPartPr>' +
        `<w:docPartBody><w:p>${run(PROMPT, '<w:rStyle w:val="PlaceholderText"/>')}</w:p></w:docPartBody>` +
        '</w:docPart></w:docParts></w:glossaryDocument>'
    ),
  });
}

const mounted: (() => void)[] = [];
afterEach(() => mounted.splice(0).forEach((cleanup) => cleanup()));

function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, document: bytes });
  mounted.push(() => {
    editor.destroy();
    container.remove();
  });
  return editor;
}
type Editor = ReturnType<typeof mount>;

/** Select the whole value of the first control and delete it, as a user does. */
function clearFirstControl(editor: Editor): void {
  const surface = editor.surface!;
  const range = surface.layout().contentControls![0]!.range!;
  surface.setSelection({
    anchor: { paragraphId: range.paragraphId, offset: range.start },
    head: { paragraphId: range.paragraphId, offset: range.end },
  });
  surface.deleteBackward();
}

/** A saved story without its root element and the attributes the editor adds to paragraphs. */
async function saved(editor: Editor, story: 'document' | 'header1'): Promise<string> {
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))[`word/${story}.xml`]!);
  return xml
    .replace(/ (?:xmlns:\w+|w14:\w+|xml:space)="[^"]*"/g, '')
    .replace(/^.*?<w:(?:hdr|document)[^>]*>(?:<w:body>)?|<w:sectPr.*$|<\/w:hdr>$/gs, '');
}

/** A prompt has the formatting of its glossary entry, and not that of the removed value. */
const promptRun = (prompt: string) => run(prompt, '<w:rStyle w:val="PlaceholderText"/>');

/** `source` as a control saves it while it shows `prompt`. */
const prompted = (source: string, prompt = PROMPT) =>
  source
    .replaceAll('<w:sdtPr>', '<w:sdtPr><w:showingPlcHdr/>')
    .replaceAll(run('Report'), promptRun(prompt));

/** The order of the children of `w:sdtPr` is not part of what these tests check. */
const contents = (xml: string) =>
  xml.replace(/<w:sdtPr>.*?<\/w:sdtPr>/gs, (properties) =>
    properties.includes('<w:showingPlcHdr/>') ? '[prompt]' : '[value]'
  );

describe('a bound control with an empty value', () => {
  const first = paragraph(control(run('Report')));

  for (const [name, shape] of Object.entries(shapes)) {
    test(`a control around ${name} keeps it when another control is cleared`, async () => {
      const copy = shape('Report');
      const editor = mount(docx('Report', first + copy, copy));
      clearFirstControl(editor);
      expect(contents(await saved(editor, 'document'))).toEndWith(contents(prompted(copy)));
      expect(contents(await saved(editor, 'header1'))).toBe(contents(prompted(copy)));

      editor.surface!.type('Plan');
      expect(contents(await saved(editor, 'document'))).toEndWith(contents(shape('Plan')));
      expect(contents(await saved(editor, 'header1'))).toBe(contents(shape('Plan')));
    });

    test(`a control around ${name} keeps it on open`, async () => {
      const editor = mount(docx('', shape('Report'), shape('Report')));
      const expected = contents(prompted(shape('Report')));
      expect(contents(await saved(editor, 'document'))).toBe(expected);
      expect(contents(await saved(editor, 'header1'))).toBe(expected);
    });
  }

  test('undo brings the value back to every control', async () => {
    const copy = shapes['a table cell']!('Report');
    const editor = mount(docx('Report', first + copy, copy));
    clearFirstControl(editor);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(contents(await saved(editor, 'document'))).toBe(contents(first + copy));
    expect(contents(await saved(editor, 'header1'))).toBe(contents(copy));
  });

  test('a control that holds a table beside its text keeps both', async () => {
    const copy = control(paragraph(run('Report')) + table(row(side + side)));
    const editor = mount(docx('Report', first, copy));
    clearFirstControl(editor);
    expect(contents(await saved(editor, 'header1'))).toBe(contents(copy));
  });

  test('a value with a character style keeps it after the prompt', async () => {
    const styled = (text: string) =>
      control(paragraph(run(text, '<w:rStyle w:val="Strong"/><w:b/>')));
    const editor = mount(docx('Report', first, styled('Report')));
    clearFirstControl(editor);
    expect(contents(await saved(editor, 'header1'))).toBe(
      contents(control(paragraph(promptRun(PROMPT)))).replace('[value]', '[prompt]')
    );
    editor.surface!.type('Plan');
    expect(contents(await saved(editor, 'header1'))).toBe(contents(styled('Plan')));
  });

  test('a cell control that was saved empty gets no paragraph under its row', async () => {
    const copy = table(row(control('').replace('></w:sdtContent>', '/>') + side));
    const editor = mount(docx('', first, copy));
    expect(contents(await saved(editor, 'header1'))).toBe(contents(prompted(copy)));
  });

  test('a control whose placeholder is not in the file shows the prompt of its type', async () => {
    const copy = control(paragraph(run('Report')), 'Missing');
    const editor = mount(docx('Report', first, copy));
    clearFirstControl(editor);
    expect(contents(await saved(editor, 'header1'))).toBe(
      contents(prompted(copy, 'Click here to enter text.'))
    );
  });
});
