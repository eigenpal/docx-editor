// A table of contents names `TOC1` to `TOC9` on its rows (`w:pStyle`, ECMA-376 Part 1
// §17.3.1.27). Inserting or rebuilding one defines each level the rows use and the document
// lacks (`w:style`, §17.7.4.17), and keeps a definition the document already has (#2353).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

function docx(body: string, extraStyles = ''): Uint8Array {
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
        '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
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

describe('TOC row styles', () => {
  test('inserting a TOC defines the levels its rows use', async () => {
    const { editor, container } = mount(docx('<w:p/>' + HEADINGS));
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
    expect(styles.TOC1).toContain('<w:uiPriority w:val="39"/>');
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
    // A second rebuild adds nothing more.
    expect(editor.exec({ type: 'refreshToc', mode: 'entire' }).ok).toBe(true);
    const again = await stylesXml(editor);
    expect(again.match(/w:styleId="TOC2"/g)).toHaveLength(1);
    editor.destroy();
    container.remove();
  });
});
