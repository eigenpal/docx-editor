// A table of contents names `TOC1` to `TOC9` on its rows (`w:pStyle`, ECMA-376 Part 1
// §17.3.1.27). Inserting or rebuilding one defines each level the rows use and the document
// lacks (`w:style`, §17.7.4.17), and keeps a definition the document already has (#2353).
// The rows themselves carry no direct indent (`w:ind`, §17.3.1.12): direct formatting is
// applied after the style (§17.7.2), so it would override the level indent of the style.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { paragraphFragmentsOf } from '../../layout/index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

function docx(
  body: string,
  extraStyles = '',
  normal = '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>'
): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="${STYLE_REL}" Target="styles.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}">` +
        normal +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>' +
        extraStyles +
        '</w:styles>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
    ),
  });
}

const heading = (level: number, text: string) =>
  `<w:p><w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const HEADINGS = heading(1, 'Introduction') + heading(2, 'Details');

async function documentXml(editor: ReturnType<typeof createDocxEditor>): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** The `w:pPr` of each paragraph styled `TOC1`…`TOC9`. */
function tocRowProperties(xml: string): string[] {
  return [...xml.matchAll(/<w:pPr><w:pStyle w:val="TOC\d"\/>.*?<\/w:pPr>/g)].map(
    (match) => match[0]
  );
}

async function stylesXml(editor: ReturnType<typeof createDocxEditor>): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/styles.xml']!);
}

function tocStyles(xml: string): Record<string, string> {
  const styles: Record<string, string> = {};
  for (const match of xml.matchAll(/<w:style [^>]*w:styleId="(TOC\d)"[^>]*>.*?<\/w:style>/g)) {
    styles[match[1]!] = match[0];
  }
  return styles;
}

function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container });
  editor.load(bytes);
  return { editor, container };
}

const DEFAULTS_12PT =
  '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>';

function insertToc(bytes: Uint8Array) {
  const mounted = mount(bytes);
  const first =
    mounted.container.querySelector<HTMLElement>('[data-paragraph-id]')!.dataset.paragraphId!;
  mounted.editor.surface!.setSelection({
    anchor: { paragraphId: first, offset: 0 },
    head: { paragraphId: first, offset: 0 },
  });
  expect(mounted.editor.exec({ type: 'insertToc' })).toEqual({ ok: true, changed: true });
  return mounted;
}

describe('TOC row styles', () => {
  test('inserting a TOC defines the levels its rows use', async () => {
    const { editor, container } = mount(docx('<w:p/>' + HEADINGS, '', DEFAULTS_12PT));
    const first = container.querySelector<HTMLElement>('[data-paragraph-id]')!.dataset.paragraphId!;
    editor.surface!.setSelection({
      anchor: { paragraphId: first, offset: 0 },
      head: { paragraphId: first, offset: 0 },
    });
    expect(editor.exec({ type: 'insertToc' })).toEqual({ ok: true, changed: true });
    const styles = tocStyles(await stylesXml(editor));
    expect(Object.keys(styles).sort()).toEqual(['TOC1', 'TOC2']);
    expect(styles.TOC1).toContain('<w:name w:val="toc 1"/>');
    expect(styles.TOC1).toContain('<w:basedOn w:val="Normal"/>');
    expect(styles.TOC1).toContain('<w:next w:val="Normal"/>');
    expect(styles.TOC1).toContain('<w:autoRedefine/>');
    expect(styles.TOC1).toContain('<w:uiPriority w:val="39"/>');
    expect(styles.TOC1).toContain('<w:semiHidden/>');
    expect(styles.TOC1).toContain('<w:unhideWhenUsed/>');
    expect(styles.TOC1).toContain('<w:spacing w:after="100"/>');
    expect(styles.TOC1).not.toContain('w:ind');
    expect(styles.TOC2).toContain('<w:ind w:left="240"/>');

    // One undo takes back the TOC and its styles together.
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(Object.keys(tocStyles(await stylesXml(editor)))).toEqual([]);
    editor.destroy();
    container.remove();
  });

  test('rebuilding a TOC keeps a level the document defines and adds the missing one', async () => {
    const own =
      '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/>' +
      '<w:pPr><w:spacing w:after="240"/></w:pPr></w:style>';
    const { editor, container } = mount(
      docx(
        '<w:sdt><w:sdtPr><w:alias w:val="Contents"/></w:sdtPr><w:sdtContent>' +
          '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-2" \\h </w:instrText><w:fldChar w:fldCharType="separate"/></w:r></w:p>' +
          '<w:p><w:r><w:t>Old cached entry</w:t></w:r></w:p>' +
          '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
          '</w:sdtContent></w:sdt>' +
          HEADINGS,
        own
      )
    );
    expect(editor.exec({ type: 'refreshToc', mode: 'entire' })).toEqual({
      ok: true,
      changed: true,
    });
    const styles = tocStyles(await stylesXml(editor));
    expect(styles.TOC1).toContain('<w:spacing w:after="240"/>');
    expect(styles.TOC1).not.toContain('w:uiPriority');
    expect(styles.TOC2).toContain('<w:name w:val="toc 2"/>');
    // No style and no document default sets a size: one level indents 10 points.
    expect(styles.TOC2).toContain('<w:ind w:left="200"/>');
    // A second rebuild adds nothing more.
    expect(editor.exec({ type: 'refreshToc', mode: 'entire' }).ok).toBe(true);
    const again = await stylesXml(editor);
    expect(again.match(/w:styleId="TOC2"/g)).toHaveLength(1);
    editor.destroy();
    container.remove();
  });

  test('the level indent is the default paragraph font size, read up its basedOn chain', async () => {
    const normal =
      '<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/>' +
      '<w:rPr><w:sz w:val="22"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/>' +
      '<w:basedOn w:val="Base"/></w:style>';
    const { editor, container } = insertToc(docx('<w:p/>' + HEADINGS, '', normal));
    expect(tocStyles(await stylesXml(editor)).TOC2).toContain('<w:ind w:left="220"/>');
    editor.destroy();
    container.remove();
  });

  test('inserted rows take their indent from the level style, not a direct indent', async () => {
    const { editor, container } = insertToc(docx('<w:p/>' + HEADINGS, '', DEFAULTS_12PT));
    const rows = tocRowProperties(await documentXml(editor));
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row).not.toContain('<w:ind');
    expect(tocStyles(await stylesXml(editor)).TOC2).toContain('<w:ind w:left="240"/>');
    editor.destroy();
    container.remove();
  });

  test('a rebuild writes rows with only their level style', async () => {
    const own =
      '<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/>' +
      '<w:pPr><w:ind w:left="480"/></w:pPr></w:style>';
    const BEGIN =
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\o "1-2" \\h </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
    const cachedRow = (style: string, direct: string, text: string, opening = '') =>
      `<w:p><w:pPr><w:pStyle w:val="${style}"/>${direct}</w:pPr>${opening}` +
      `<w:r><w:t>${text}</w:t></w:r></w:p>`;
    // The first cached row holds the field opening, as in a saved table of contents.
    const body =
      '<w:sdt><w:sdtPr><w:alias w:val="Contents"/></w:sdtPr><w:sdtContent>' +
      cachedRow(
        'TOC1',
        '<w:keepNext/><w:tabs><w:tab w:val="left" w:pos="2000"/></w:tabs><w:spacing w:before="77"/>' +
          '<w:jc w:val="center"/><w:rPr><w:b/></w:rPr>',
        'Old one',
        BEGIN
      ) +
      cachedRow('TOC2', '<w:spacing w:before="77"/><w:ind w:left="240"/>', 'Old two') +
      '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
      '</w:sdtContent></w:sdt>' +
      HEADINGS;
    const { editor, container } = mount(docx(body, own, DEFAULTS_12PT));
    // A loaded document keeps its cached rows unchanged until the TOC is rebuilt.
    expect(await documentXml(editor)).toContain('<w:ind w:left="240"/>');
    expect(editor.exec({ type: 'refreshToc', mode: 'entire' })).toEqual({
      ok: true,
      changed: true,
    });
    const xml = await documentXml(editor);
    // Direct formatting applies after the level style (§17.7.2), so a rebuild carries none
    // of the cached rows' direct properties over.
    expect(tocRowProperties(xml)).toEqual([
      '<w:pPr><w:pStyle w:val="TOC1"/></w:pPr>',
      '<w:pPr><w:pStyle w:val="TOC2"/></w:pPr>',
    ]);
    for (const dropped of [
      '<w:keepNext',
      'w:pos="2000"',
      '<w:spacing',
      '<w:jc',
      '<w:ind',
      '<w:b/>',
    ]) {
      expect(xml).not.toContain(dropped);
    }
    // The document's own TOC2 indent governs the rebuilt row.
    expect(tocStyles(await stylesXml(editor)).TOC2).toContain('<w:ind w:left="480"/>');
    editor.destroy();
    container.remove();
  });

  test('a page number refresh keeps the direct properties of the cached rows', async () => {
    const own =
      '<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/>' +
      '<w:pPr><w:ind w:left="480"/></w:pPr></w:style>';
    const BEGIN =
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> TOC \\o "1-2" \\h </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>';
    const cachedRow = (style: string, direct: string, text: string, opening = '') =>
      `<w:p><w:pPr><w:pStyle w:val="${style}"/>${direct}</w:pPr>${opening}` +
      `<w:r><w:t>${text}</w:t></w:r></w:p>`;
    // The first cached row holds the field opening, as in a saved table of contents.
    const body =
      '<w:sdt><w:sdtPr><w:alias w:val="Contents"/></w:sdtPr><w:sdtContent>' +
      cachedRow(
        'TOC1',
        '<w:keepNext/><w:tabs><w:tab w:val="left" w:pos="2000"/></w:tabs><w:spacing w:before="77"/>' +
          '<w:jc w:val="center"/><w:rPr><w:b/></w:rPr>',
        'Old one',
        BEGIN
      ) +
      cachedRow('TOC2', '<w:spacing w:before="77"/><w:ind w:left="240"/>', 'Old two') +
      '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
      '</w:sdtContent></w:sdt>' +
      HEADINGS;
    const { editor, container } = mount(docx(body, own, DEFAULTS_12PT));
    // Only the page numbers change: the rows themselves, and their direct properties, stay.
    expect(editor.exec({ type: 'refreshToc', mode: 'pageNumbers' }).ok).toBe(true);
    const xml = await documentXml(editor);
    expect(xml).toContain('<w:jc w:val="center"/>');
    expect(xml).toContain('<w:ind w:left="240"/>');
    expect(xml).toContain('Old two');
    editor.destroy();
    container.remove();
  });
});

const opening =
  '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-2" \\h </w:instrText><w:fldChar w:fldCharType="separate"/></w:r>';
const closing = '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
function cached(name: string, after: number, indent: number, first = false) {
  return (
    '<w:p><w:pPr><w:pStyle w:val="TOC1"/><w:tabs><w:tab w:val="right" w:pos="8800" w:leader="hyphen"/></w:tabs>' +
    `<w:spacing w:after="${after}" w:line="276" w:lineRule="auto"/><w:ind w:left="${indent}"/></w:pPr>` +
    (first ? opening : '') +
    `<w:hyperlink w:anchor="_Toc123"><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:b/><w:sz w:val="26"/></w:rPr><w:t>${name}</w:t></w:r></w:hyperlink></w:p>`
  );
}
test('missing level styles recover only common properties and survive another refresh after reopening', async () => {
  const { editor, container } = mount(
    docx(cached('A', 0, 360, true) + cached('B', 0, 480) + closing + HEADINGS)
  );
  try {
    for (let i = 0; i < 2; i++) {
      expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
      const style = tocStyles(await stylesXml(editor)).TOC1!;
      expect(style).toContain('w:after="0"');
      expect(style).toContain('w:line="276"');
      expect(style).toContain('w:leader="hyphen"');
      expect(style).toContain('w:pos="8800"');
      expect(style).toContain('w:ascii="Arial"');
      expect(style).toContain('<w:b/>');
      expect(style).toContain('<w:sz w:val="26"/>');
      expect(style).not.toContain('w:ind');
      expect(await documentXml(editor)).toContain('<w:tab/>');
      editor.load(await editor.save());
    }
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('tab attributes can differ in order, while conflicting colors and spacing units stay out of the style', async () => {
  const first = cached('A', 0, 200, true).replace(
    '<w:b/>',
    '<w:b/><w:color w:val="123456" w:themeColor="text1"/>'
  );
  const second = cached('B', 0, 200)
    .replace('<w:b/>', '<w:b/><w:color w:val="ABCDEF" w:themeColor="text1"/>')
    .replace('w:val="right" w:pos="8800"', 'w:pos="8800" w:val="right"')
    .replace('w:lineRule="auto"', 'w:lineRule="exact"');
  const { editor, container } = mount(docx(first + second + closing + HEADINGS));
  try {
    expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
    const level = tocStyles(await stylesXml(editor)).TOC1!;
    expect(level).toContain('w:leader="hyphen"');
    expect(level).toContain('w:after="0"');
    expect(level).not.toContain('w:color');
    expect(level).not.toContain('w:line');
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('a document style named toc 1 with a different id wins over direct formatting', async () => {
  const own =
    '<w:style w:type="paragraph" w:styleId="Sommaire1"><w:name w:val="toc 1"/><w:pPr><w:spacing w:after="300"/></w:pPr></w:style>';
  const { editor, container } = mount(docx(cached('A', 0, 360, true) + closing + HEADINGS, own));
  try {
    expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
    expect(await documentXml(editor)).toContain('<w:pStyle w:val="Sommaire1"/>');
    expect(await stylesXml(editor)).toContain('w:after="300"');
    expect(tocStyles(await stylesXml(editor)).TOC1).toBeUndefined();
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('moving an inherited page stop cancels its old position and keeps unrelated style properties', async () => {
  const base =
    '<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/>' +
    '<w:pPr><w:tabs><w:tab w:val="right" w:pos="8200" w:leader="underscore"/></w:tabs></w:pPr>' +
    '<w:rPr><w:sz w:val="28"/></w:rPr></w:style>';
  const child =
    '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/><w:basedOn w:val="Base"/>' +
    '<w:pPr><w:keepNext/><w:spacing w:before="40" w:after="80"/></w:pPr>' +
    '<w:rPr><w:lang w:val="fr-FR"/></w:rPr></w:style>';
  const { editor, container } = mount(
    docx(cached('A', 0, 360, true) + closing + HEADINGS, base + child)
  );
  try {
    expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
    expect(await documentXml(editor)).toContain('<w:tab/>');
    const customize = () => {
      const button = container.querySelector<HTMLButtonElement>('.docx-toc-tab__customize')!;
      button.dispatchEvent(
        new PointerEvent('pointerdown', {
          button: 0,
          pointerId: 1,
          bubbles: true,
          cancelable: true,
        })
      );
      const dialog = container.querySelector<HTMLDialogElement>('dialog')!;
      const level = dialog.querySelector<HTMLSelectElement>('[name=level]')!;
      level.value = '0';
      level.dispatchEvent(new Event('change', { bubbles: true }));
      return dialog;
    };
    const baseBefore = (await stylesXml(editor)).match(
      /<w:style [^>]*w:styleId="Base"[^>]*>.*?<\/w:style>/
    )![0];
    const dialog = customize();
    const field = (name: string) => dialog.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
    expect(field('position').value).toBe('410');
    expect(field('leader').value).toBe('underscore');
    expect(field('size').value).toBe('14');
    field('position').value = '445';
    field('after').value = '8';
    for (const key of ['position', 'after'])
      field(key).dispatchEvent(new Event('input', { bubbles: true }));
    dialog.querySelector<HTMLButtonElement>('[type=submit]')!.click();
    const xml = await stylesXml(editor);
    const level = tocStyles(xml).TOC1!;
    for (const property of [
      'w:pos="8200" w:val="clear"',
      'w:pos="8900"',
      'w:leader="underscore"',
      'w:after="160"',
      'w:before="40"',
      '<w:keepNext/>',
      '<w:lang w:val="fr-FR"/>',
      '<w:basedOn w:val="Base"/>',
    ])
      expect(level).toContain(property);
    expect(level).not.toContain('w:sz');
    expect(xml).toContain(baseBefore);
    expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
    expect(await stylesXml(editor)).toBe(xml);
    const next = customize();
    const position = next.querySelector<HTMLInputElement>('[name=position]')!;
    expect(position.value).toBe('445');
    position.value = '420';
    position.dispatchEvent(new Event('input', { bubbles: true }));
    next.querySelector<HTMLButtonElement>('[type=submit]')!.click();
    const moved = tocStyles(await stylesXml(editor)).TOC1!;
    expect(moved).toContain('w:pos="8200" w:val="clear"');
    expect(moved).toContain('w:pos="8400"');
    expect(moved).not.toContain('w:pos="8900"');
  } finally {
    editor.destroy();
    container.remove();
  }
});

function openLevelEditor(container: HTMLElement) {
  container.querySelector<HTMLButtonElement>('.docx-toc-tab__customize')!.click();
  const dialog = container.querySelector<HTMLDialogElement>('dialog.docx-toc-dialog')!;
  const field = (name: string) => dialog.querySelector<HTMLSelectElement>(`[name="${name}"]`)!;
  return {
    field,
    level: field('level'),
    italic: dialog.querySelector<HTMLInputElement>('[name=italic]')!,
    indent: dialog.querySelector<HTMLInputElement>('[name=indent]')!,
    leader: field('leader'),
    change(name: string, value: string) {
      const node = field(name);
      node.value = value;
      node.dispatchEvent(new Event('change', { bubbles: true }));
    },
    apply: () => dialog.querySelector<HTMLButtonElement>('[type=submit]')!.click(),
  };
}

const savedLevels =
  '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>' +
  opening +
  '<w:r><w:t>Introduction</w:t></w:r></w:p>' +
  '<w:p><w:pPr><w:pStyle w:val="TOC2"/></w:pPr><w:r><w:t>Details</w:t></w:r></w:p>' +
  closing +
  HEADINGS;

test('a saved level without spacing or indent keeps inheriting both after update and customization', async () => {
  const normal =
    '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/>' +
    '<w:pPr><w:spacing w:after="40"/><w:ind w:left="60"/></w:pPr></w:style>';
  const { editor, container } = mount(docx(savedLevels, '', normal));
  try {
    for (const action of ['entire', 'customize', 'pageNumbers', 'entire'] as const) {
      const dialog = openLevelEditor(container);
      for (const level of ['0', '1']) {
        dialog.change('level', level);
        expect(dialog.field('after').value).toBe('2');
        expect(dialog.indent.value).toBe('3');
      }
      if (action === 'customize') dialog.italic.click();
      dialog.apply();
      if (action !== 'customize')
        expect(editor.exec({ type: 'refreshToc', mode: action }).ok).toBe(true);
      const styles = tocStyles(await stylesXml(editor));
      expect(Object.keys(styles)).toEqual(['TOC1', 'TOC2']);
      for (const style of Object.values(styles)) {
        expect(style).toContain('<w:basedOn w:val="Normal"/>');
        expect(style).not.toContain('<w:spacing');
        expect(style).not.toContain('<w:ind');
      }
      editor.load(await editor.save());
    }
  } finally {
    editor.destroy();
    container.remove();
  }
});

for (const alignment of ['left', 'start']) {
  test(`a ${alignment} numbering tab does not displace a right-margin page number`, async () => {
    const separator = `<w:tab w:pos="440" w:val="${alignment}"/>`;
    const styles =
      '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/>' +
      `<w:pPr><w:tabs>${separator}</w:tabs></w:pPr></w:style>` +
      '<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/><w:basedOn w:val="TOC1"/></w:style>';
    const { editor, container } = mount(docx(savedLevels, styles));
    try {
      for (const mode of ['entire', 'pageNumbers', 'entire'] as const) {
        const dialog = openLevelEditor(container);
        for (const level of ['0', '1']) {
          dialog.change('level', level);
          expect(dialog.field('alignment').value).toBe('right');
          expect(Number(dialog.field('position').value)).toBeGreaterThan(22);
          expect(dialog.leader.value).toBe('dot');
        }
        dialog.apply();
        expect(editor.exec({ type: 'refreshToc', mode }).ok).toBe(true);
        const xml = await documentXml(editor);
        expect(xml.match(/<w:ptab [^>]+>/g)).toHaveLength(2);
        for (const tab of xml.match(/<w:ptab [^>]+>/g)!) {
          expect(tab).toContain('w:alignment="right"');
          expect(tab).toContain('w:relativeTo="margin"');
          expect(tab).toContain('w:leader="dot"');
        }
        expect(tocStyles(await stylesXml(editor)).TOC1).toContain(separator);
        editor.load(await editor.save());
      }
      const custom = openLevelEditor(container);
      custom.change('leader', 'hyphen');
      custom.apply();
      const level = tocStyles(await stylesXml(editor)).TOC1!;
      expect(level).toContain(separator);
      expect(level).toContain('w:leader="hyphen"');
      for (const mode of ['pageNumbers', 'entire'] as const) {
        editor.load(await editor.save());
        expect(editor.exec({ type: 'refreshToc', mode }).ok).toBe(true);
        const xml = await documentXml(editor);
        expect(xml.match(/<w:tab\/>/g)).toHaveLength(2);
        expect(xml.match(/<w:tab w:pos="440" w:val="clear"\/>/g)).toHaveLength(2);
      }
    } finally {
      editor.destroy();
      container.remove();
    }
  });
}

test('explicit left and center page tabs still work without visible leaders after reopening', async () => {
  const { editor, container } = mount(docx(savedLevels));
  try {
    const dialog = openLevelEditor(container);
    dialog.change('leader', 'none');
    dialog.change('level', '0');
    dialog.change('alignment', 'left');
    dialog.change('level', '1');
    dialog.change('alignment', 'center');
    dialog.apply();
    editor.load(await editor.save());
    expect(editor.exec({ type: 'refreshToc', mode: 'entire' }).ok).toBe(true);
    expect((await documentXml(editor)).match(/<w:tab\/>/g)).toHaveLength(2);
    const reopened = openLevelEditor(container);
    reopened.change('level', '0');
    expect(reopened.field('alignment').value).toBe('left');
    expect(reopened.leader.value).toBe('none');
    reopened.change('level', '1');
    expect(reopened.field('alignment').value).toBe('center');
    expect(reopened.leader.value).toBe('none');
    reopened.apply();
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('Customize resolves the theme and keeps theme references when only the leader changes', async () => {
  const styles =
    '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/>' +
    '<w:rPr><w:rFonts w:ascii="Old face" w:asciiTheme="majorHAnsi"/>' +
    '<w:color w:val="auto" w:themeColor="accent1" w:themeShade="80"/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/><w:basedOn w:val="TOC1"/>' +
    '<w:rPr><w:rFonts w:ascii="Arial"/><w:color w:val="112233"/></w:rPr></w:style>';
  const parts = unzipSync(docx(savedLevels, styles));
  const theme = 'word/theme/theme1.xml';
  parts['[Content_Types].xml'] = strToU8(
    strFromU8(parts['[Content_Types].xml']!).replace(
      '</Types>',
      `<Override PartName="/${theme}" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/></Types>`
    )
  );
  parts['word/_rels/document.xml.rels'] = strToU8(
    strFromU8(parts['word/_rels/document.xml.rels']!).replace(
      '</Relationships>',
      `<Relationship Id="theme" Type="${STYLE_REL.replace('/styles', '/theme')}" Target="theme/theme1.xml"/></Relationships>`
    )
  );
  const slots = [
    'dk1',
    'lt1',
    'dk2',
    'lt2',
    'accent1',
    'accent2',
    'accent3',
    'accent4',
    'accent5',
    'accent6',
  ];
  parts[theme] = strToU8(
    '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Test"><a:themeElements><a:clrScheme name="Test">' +
      slots.map((slot) => `<a:${slot}><a:srgbClr val="3666CC"/></a:${slot}>`).join('') +
      '</a:clrScheme><a:fontScheme name="Test"><a:majorFont><a:latin typeface="Cambria"/></a:majorFont>' +
      '<a:minorFont><a:latin typeface="Arial"/></a:minorFont></a:fontScheme></a:themeElements></a:theme>'
  );
  const { editor, container } = mount(zipSync(parts));
  try {
    const dialog = openLevelEditor(container);
    dialog.change('level', '0');
    expect(dialog.field('font').value).toBe('Cambria');
    expect(dialog.field('color').value).toBe('#1b3366');
    dialog.change('level', '1');
    expect(dialog.field('font').value).toBe('Arial');
    expect(dialog.field('color').value).toBe('#112233');
    dialog.change('level', 'all');
    dialog.change('leader', 'hyphen');
    dialog.apply();
    const level = tocStyles(await stylesXml(editor)).TOC1!;
    expect(level).toContain('w:asciiTheme="majorHAnsi"');
    expect(level).toContain('w:themeColor="accent1"');
    expect(level).toContain('w:themeShade="80"');
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('All levels reads and edits only the levels in the field, including a nonzero first level', async () => {
  const styles =
    '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/><w:rPr><w:i/></w:rPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="TOC3"><w:name w:val="toc 3"/><w:rPr><w:i/></w:rPr></w:style>';
  const { editor, container } = mount(docx(savedLevels.replace('"1-2"', '"2-3"'), styles));
  try {
    const before = tocStyles(await stylesXml(editor));
    const dialog = openLevelEditor(container);
    expect([...dialog.level.options].map((option) => option.textContent)).toEqual([
      'All levels',
      '2',
      '3',
    ]);
    expect(dialog.italic.indeterminate).toBe(false);
    expect(dialog.italic.checked).toBe(true);
    dialog.change('leader', 'hyphen');
    dialog.change('level', '2');
    dialog.italic.click();
    dialog.apply();
    const saved = tocStyles(await stylesXml(editor));
    expect(Object.keys(saved)).toEqual(['TOC1', 'TOC2', 'TOC3']);
    expect(saved.TOC1).toBe(before.TOC1!);
    expect(saved.TOC2).toContain('<w:i/>');
    expect(saved.TOC3).toContain('<w:i w:val="0"/>');
    for (const level of ['TOC2', 'TOC3']) expect(saved[level]).toContain('w:leader="hyphen"');
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('customization combines heading and TC field ranges without adding the levels between them', () => {
  const { editor, container } = mount(docx(savedLevels.replace('"1-2"', '"1-2" \\f C \\l "5-6"')));
  try {
    const dialog = openLevelEditor(container);
    expect([...dialog.level.options].map((option) => option.textContent)).toEqual([
      'All levels',
      '1',
      '2',
      '5',
      '6',
    ]);
    dialog.apply();
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('applying a common leader never copies an unknown imported leader into other styles', async () => {
  const styles =
    '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/>' +
    '<w:pPr><w:tabs><w:tab w:val="right" w:pos="8200" w:leader="unknown"/></w:tabs></w:pPr></w:style>';
  const { editor, container } = mount(docx(cached('A', 0, 360, true) + closing + HEADINGS, styles));
  try {
    const dialog = openLevelEditor(container);
    expect(dialog.leader.value).toBe('');
    dialog.change('level', '0');
    expect(dialog.leader.value).toBe('none');
    dialog.change('level', 'all');
    dialog.change('leader', 'none');
    dialog.apply();
    const saved = await stylesXml(editor);
    // Keep the original value untouched. The other levels use the displayed fallback.
    expect(tocStyles(saved).TOC1).toContain('w:leader="unknown"');
    expect(saved.match(/w:leader="unknown"/g)).toHaveLength(1);
    expect(saved.match(/w:leader="none"/g)).toHaveLength(1);
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('sharing a leader keeps the alignment, position and earlier tabs of each level', async () => {
  const styles =
    '<w:style w:type="paragraph" w:styleId="TOC1"><w:name w:val="toc 1"/>' +
    '<w:pPr><w:tabs><w:tab w:val="left" w:pos="200"/>' +
    '<w:tab w:val="end" w:pos="440pt" w:leader="dot"/></w:tabs></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="TOC2"><w:name w:val="toc 2"/>' +
    '<w:pPr><w:tabs><w:tab w:val="center" w:pos="8200" w:leader="dot"/></w:tabs>' +
    '<w:ind w:left="360"/></w:pPr><w:rPr><w:i/></w:rPr></w:style>';
  const { editor, container } = mount(docx(cached('A', 0, 360, true) + closing + HEADINGS, styles));
  try {
    const dialog = openLevelEditor(container);
    expect(dialog.level.value).toBe('all');
    dialog.change('leader', 'hyphen');
    dialog.apply();
    const saved = tocStyles(await stylesXml(editor));
    expect(Object.keys(saved)).toEqual(['TOC1', 'TOC2']);
    for (const style of Object.values(saved))
      expect(style.match(/w:leader="hyphen"/g)).toHaveLength(1);
    expect(saved.TOC1).toContain('w:val="end"');
    expect(saved.TOC1).toContain('w:pos="440pt"');
    expect(saved.TOC1).toContain('w:pos="200"');
    expect(saved.TOC2).toContain('w:val="center"');
    expect(saved.TOC2).toContain('w:pos="8200"');
    expect(saved.TOC2).toContain('w:left="360"');
    expect(saved.TOC2).toContain('<w:i/>');
    editor.load(await editor.save());
    for (const mode of ['pageNumbers', 'entire'] as const) {
      expect(editor.exec({ type: 'refreshToc', mode }).ok).toBe(true);
      expect(tocStyles(await stylesXml(editor))).toEqual(saved);
    }
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('switching scope keeps individual drafts and allows a shared edit on a mixed table', async () => {
  const { editor, container } = insertToc(docx('<w:p/>' + HEADINGS));
  try {
    const first = openLevelEditor(container);
    first.change('level', '0');
    first.change('leader', 'hyphen');
    first.change('level', '1');
    expect(first.leader.value).toBe('dot');
    first.apply();
    const mixed = tocStyles(await stylesXml(editor));
    expect(Object.keys(mixed)).toHaveLength(2);
    expect(mixed.TOC1).toContain('w:leader="hyphen"');
    expect(mixed.TOC2).not.toContain('w:leader="hyphen"');
    editor.load(await editor.save());
    const next = openLevelEditor(container);
    expect(next.level.value).toBe('all');
    expect(next.leader.value).toBe('');
    next.change('level', '0');
    expect(next.leader.value).toBe('hyphen');
    next.change('level', '1');
    expect(next.leader.value).toBe('dot');
    next.change('level', 'all');
    next.change('leader', 'underscore');
    next.change('level', '1');
    expect(next.leader.value).toBe('underscore');
    next.apply();
    const linked = await stylesXml(editor);
    expect(linked.match(/w:leader="underscore"/g)).toHaveLength(3);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(tocStyles(await stylesXml(editor))).toEqual(mixed);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(await stylesXml(editor)).toBe(linked);
  } finally {
    editor.destroy();
    container.remove();
  }
});

test('Italic applies to every level by default without copying the first indent or leader', async () => {
  const { editor, container } = insertToc(docx('<w:p/>' + HEADINGS));
  try {
    const first = openLevelEditor(container);
    first.change('level', '0');
    first.italic.click();
    first.change('leader', 'hyphen');
    first.change('level', '1');
    expect(first.italic.checked).toBe(false);
    first.change('indent', '24');
    first.apply();
    const mixed = tocStyles(await stylesXml(editor));
    expect(mixed.TOC1).toContain('<w:i w:val="1"/>');
    expect(mixed.TOC2).not.toContain('<w:i ');
    editor.load(await editor.save());
    const all = openLevelEditor(container);
    expect(all.level.value).toBe('all');
    expect(all.italic.indeterminate).toBe(true);
    expect(all.indent.placeholder).toBe('Mixed');
    expect(all.indent.value).toBe('');
    expect(all.indent.disabled).toBe(true);
    expect(all.leader.value).toBe('');
    all.italic.click();
    expect(all.italic.checked).toBe(true);
    all.change('level', '1');
    expect(all.indent.disabled).toBe(false);
    expect(all.italic.checked).toBe(true);
    expect(all.indent.value).toBe('24');
    all.apply();
    const linked = tocStyles(await stylesXml(editor));
    expect(Object.keys(linked)).toEqual(['TOC1', 'TOC2', 'TOC3']);
    for (const style of Object.values(linked)) expect(style).toContain('<w:i w:val="1"/>');
    expect(linked.TOC1).toBe(mixed.TOC1!);
    expect(linked.TOC2).toContain('w:left="480"');
    expect(linked.TOC2).not.toContain('w:leader="hyphen"');
    editor.load(await editor.save());
    expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
    expect(tocStyles(await stylesXml(editor))).toEqual(linked);
    const single = openLevelEditor(container);
    expect(single.italic.checked).toBe(true);
    single.change('level', '1');
    single.italic.click();
    single.apply();
    const final = tocStyles(await stylesXml(editor));
    expect(final.TOC1).toBe(linked.TOC1!);
    expect(final.TOC2).toContain('<w:i w:val="0"/>');
    expect(final.TOC3).toBe(linked.TOC3!);
  } finally {
    editor.destroy();
    container.remove();
  }
});

// Expected values come from the fixture, independent of the dialog and style readers.
// Check every painted run after saving, including page numbers and mixed title formatting.
for (const setup of [
  'saved',
  'no indent or spacing',
  'mixed runs',
  'defined',
  'left only',
  'inherited',
]) {
  test(`all update paths and a second refresh after reopening — ${setup}`, async () => {
    const defined = ['defined', 'left only', 'inherited'].includes(setup);
    const inherited = setup === 'inherited';
    const mixed = setup === 'mixed runs';
    const plain = setup === 'no indent or spacing';
    const separator = '<w:tabs><w:tab w:val="left" w:pos="440"/></w:tabs>';
    const base = inherited
      ? '<w:style w:type="paragraph" w:styleId="Base"><w:name w:val="Base"/><w:pPr>' +
        '<w:tabs><w:tab w:val="right" w:pos="8200" w:leader="underscore"/></w:tabs></w:pPr></w:style>'
      : '';
    const names = ['Introduction', 'Details'];
    const styles = defined
      ? base +
        names
          .map(
            (_, i) =>
              `<w:style w:type="paragraph" w:styleId="TOC${i + 1}"><w:name w:val="toc ${i + 1}"/>` +
              (inherited ? '<w:basedOn w:val="Base"/>' : '') +
              '<w:pPr>' +
              (setup === 'left only' ? separator : '') +
              `<w:spacing w:after="80"/><w:ind w:left="${i * 240}"/></w:pPr>` +
              '<w:rPr><w:sz w:val="24"/></w:rPr></w:style>'
          )
          .join('')
      : '';
    const saved = names
      .map(
        (name, i) =>
          `<w:p><w:pPr><w:pStyle w:val="TOC${i + 1}"/>` +
          (plain ? '' : `<w:spacing w:after="20"/><w:ind w:left="${i * 160}"/>`) +
          '</w:pPr>' +
          (i ? '' : opening) +
          '<w:r><w:rPr><w:b/>' +
          (mixed ? '<w:i/>' : '') +
          `<w:sz w:val="22"/></w:rPr><w:t>${name}</w:t></w:r>` +
          '<w:r><w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/></w:r>' +
          '<w:r><w:rPr><w:b/><w:sz w:val="22"/></w:rPr><w:t>9</w:t></w:r></w:p>'
      )
      .join('');
    const normal =
      '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/>' +
      '<w:pPr><w:spacing w:after="60"/></w:pPr></w:style>';
    const { editor, container } = mount(docx(saved + closing + HEADINGS, styles, normal));
    try {
      for (const action of ['pageNumbers', 'entire', 'single', 'all', 'again'] as const) {
        const numbersOnly = action === 'pageNumbers';
        const styled = defined && !numbersOnly;
        if (action === 'single' || action === 'all') {
          const dialog = openLevelEditor(container);
          expect(dialog.field('after').value).toBe(defined ? '4' : plain ? '3' : '1');
          if (action === 'single') dialog.change('level', '0');
          dialog.italic.click();
          dialog.change('leader', action === 'single' ? 'hyphen' : 'middleDot');
          dialog.apply();
        } else {
          expect(
            editor.exec({ type: 'refreshToc', mode: numbersOnly ? 'pageNumbers' : 'entire' }).ok
          ).toBe(true);
        }
        editor.load(await editor.save());
        const lines = editor
          .surface!.layout()
          .pages.flatMap((page) => paragraphFragmentsOf(page).flatMap((fragment) => fragment.lines))
          .filter((line) => line.spans.some((span) => span.text === '\t'));
        expect(lines).toHaveLength(2);
        lines.forEach((line, i) => {
          const all = action === 'all' || action === 'again';
          const single = action === 'single' && i === 0;
          const tab = line.spans.find((span) => span.text === '\t')!;
          expect(tab.tabLeader).toBe(
            all ? 'middleDot' : single ? 'hyphen' : styled && inherited ? 'underscore' : 'dot'
          );
          const runs = line.spans.filter((span) => span.text.trim());
          expect(runs.map((span) => span.text).join('')).toBe(names[i] + '1');
          expect(runs[0]!.box.x).toBeCloseTo(i * (styled ? 12 : plain ? 0 : 8), 3);
          const number = runs.at(-1)!;
          expect(number.box.x + number.box.width).toBeCloseTo(styled && inherited ? 410 : 468, 3);
          for (const run of runs) {
            expect(run.style.fontSizePt).toBe(styled ? 12 : 11);
            expect(run.style.bold).toBe(!styled);
            expect(run.style.italic).toBe(
              all || single || (mixed && numbersOnly && run !== number)
            );
          }
        });
      }
    } finally {
      editor.destroy();
      container.remove();
    }
  });
}
