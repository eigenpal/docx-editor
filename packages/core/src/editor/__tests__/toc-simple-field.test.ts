import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

// A table of contents written as a simple field: `w:fldSimple` (`CT_SimpleField`, §17.16.19)
// whose instruction is `TOC` (§17.16.5.68). It is detected like a complex field, and a refresh
// rewrites it as the complex field (`w:fldChar`, §17.16.18; `w:instrText`, §17.16.23) whose
// result spans the generated paragraphs.

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const STYLE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

const STYLES =
  `<w:styles xmlns:w="${W}">` +
  '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>' +
  '</w:styles>';

function docx(body: string): Uint8Array {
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
    'word/styles.xml': strToU8(STYLES),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const INSTR = ' TOC \\o &quot;1-3&quot; \\h \\z \\u ';
const SIMPLE_TOC = `<w:p><w:fldSimple w:instr="${INSTR}"><w:r><w:t>Contents placeholder</w:t></w:r></w:fldSimple></w:p>`;
const EMPTY_SIMPLE_TOC = `<w:p><w:fldSimple w:instr="${INSTR}"/></w:p>`;
const para = (text: string, style?: string) =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const HEADINGS =
  para('Introduction', 'Heading1') +
  para('Body text') +
  para('Details', 'Heading2') +
  para('Closing', 'Heading1');

async function documentXml(editor: ReturnType<typeof createDocxEditor>): Promise<string> {
  const bytes = new Uint8Array(await editor.save());
  return strFromU8(unzipSync(bytes)['word/document.xml']!);
}

function mount(body: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container });
  editor.load(docx(body));
  return { container, editor };
}

function fragmentWith(container: HTMLElement, text: string): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>('.docx-paragraph-fragment')].find((element) =>
    element.textContent?.includes(text)
  );
}

describe('table of contents as a simple field', () => {
  test('is detected, read-only, and offered for refresh', async () => {
    const { container, editor } = mount(para('Before') + SIMPLE_TOC + HEADINGS);
    expect(editor.can({ type: 'refreshToc' }).ok).toBe(true);
    expect(editor.can({ type: 'refreshToc', mode: 'pageNumbers' }).ok).toBe(true);

    const row = fragmentWith(container, 'Contents placeholder');
    expect(row).toBeDefined();
    expect(row!.hasAttribute('data-docx-read-only')).toBe(true);
    // Inside the field's result: the field starts the paragraph, so offset 0 is before it.
    const paragraphId = row!.dataset.paragraphId!;
    editor.surface!.setSelection({
      anchor: { paragraphId, offset: 4 },
      head: { paragraphId, offset: 4 },
    });
    editor.surface!.type('tamper');
    expect(await documentXml(editor)).not.toContain('tamper');

    const open = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    row!.querySelector('[data-paragraph-id]')?.dispatchEvent(open);
    expect(editor.snapshot().tocContext).not.toBeNull();
    editor.destroy();
  });

  test('a refresh writes a complex field with one row per heading, as one undo step', async () => {
    const { container, editor } = mount(para('Before') + SIMPLE_TOC + para('After') + HEADINGS);
    expect(editor.exec({ type: 'refreshToc', mode: 'entire' })).toEqual({
      ok: true,
      changed: true,
    });
    const xml = await documentXml(editor);
    expect(xml).not.toContain('w:fldSimple');
    expect(xml).not.toContain('Contents placeholder');
    expect(xml).toContain('w:fldCharType="begin"');
    expect(xml).toContain('TOC \\o &quot;1-3&quot; \\h \\z \\u');
    for (const style of ['TOC1', 'TOC2']) expect(xml).toContain(`w:val="${style}"`);
    // The begin marker opens the first row, and the end marker closes the last one.
    const body = xml.slice(xml.indexOf('<w:body>'));
    const rows = body.split(/<w:p[ >]/).filter((p) => p.includes('w:pStyle w:val="TOC'));
    expect(rows.length).toBe(3);
    expect(rows[0]).toContain('w:fldCharType="begin"');
    expect(body.indexOf('w:fldCharType="end"')).toBeLessThan(body.indexOf('>After<'));
    expect(body.indexOf('>Before<')).toBeLessThan(body.indexOf('w:fldCharType="begin"'));

    // The refreshed TOC is still a TOC: read-only and refreshable again.
    expect(fragmentWith(container, 'Details')?.hasAttribute('data-docx-read-only')).toBe(true);
    expect(editor.exec({ type: 'refreshToc', mode: 'entire' }).ok).toBe(true);
    expect(editor.exec({ type: 'refreshToc', mode: 'pageNumbers' }).ok).toBe(true);

    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    const restored = await documentXml(editor);
    expect(restored).toContain('w:fldSimple');
    expect(restored).toContain('Contents placeholder');
    editor.destroy();
  });

  test('a page-number refresh rebuilds a simple field, which holds no rows', async () => {
    const { editor } = mount(EMPTY_SIMPLE_TOC + HEADINGS);
    expect(editor.exec({ type: 'refreshToc', mode: 'pageNumbers' })).toEqual({
      ok: true,
      changed: true,
    });
    const xml = await documentXml(editor);
    expect(xml).not.toContain('w:fldSimple');
    expect(xml).toContain('w:val="TOC1"');
    editor.destroy();
  });

  test('removal keeps the text around the field', async () => {
    const { editor } = mount(SIMPLE_TOC + HEADINGS);
    expect(editor.exec({ type: 'removeToc' })).toEqual({ ok: true, changed: true });
    const xml = await documentXml(editor);
    expect(xml).not.toContain('w:fldSimple');
    expect(xml).not.toContain('Contents placeholder');
    expect(xml).toContain('Introduction');
    editor.destroy();
  });

  test('other simple fields are not tables of contents', () => {
    const { editor } = mount(
      `<w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>` + HEADINGS
    );
    expect(editor.can({ type: 'refreshToc' }).ok).toBe(false);
    editor.destroy();
  });
});
