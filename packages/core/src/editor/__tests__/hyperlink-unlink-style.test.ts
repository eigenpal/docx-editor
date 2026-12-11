// Remove link in the editor takes the link's character style off the text.
//
// Insert link marks the runs with the hyperlink character style (`w:rStyle`, ECMA-376
// §17.3.2.29), so the text paints with the link color and underline. Remove link takes the
// `w:hyperlink` (§17.16.22) away, and the style must go with it, or the text stays underlined.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
const PID = '/word/document.xml#0.0.0';

function docx(paragraph: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${paragraph}</w:body></w:document>`
    ),
  });
}

const PLAIN = '<w:p><w:r><w:t xml:space="preserve">Visit example today</w:t></w:r></w:p>';

const editors: DocxEditorInstance[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const container of containers.splice(0)) container.remove();
});

function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ container, document: bytes });
  editors.push(editor);
  if (!editor.surface) throw new Error('surface failed to mount');
  const select = (start: number, end = start) =>
    editor.surface!.setSelection({
      anchor: { paragraphId: PID, offset: start },
      head: { paragraphId: PID, offset: end },
    });
  const documentXml = () =>
    strFromU8(unzipSync(editor.surface!.session.save())['word/document.xml']!);
  const word = () => {
    const spans = [...container.querySelectorAll<HTMLElement>('.docx-pages span')];
    return spans.find((span) => span.textContent === 'example') ?? null;
  };
  return { editor, container, select, documentXml, word };
}

function underlined(element: HTMLElement | null): boolean {
  for (let node = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if ((style.textDecorationLine || style.textDecoration).includes('underline')) return true;
    if (node.classList.contains('docx-pages')) break;
  }
  return false;
}

describe('remove link', () => {
  test('a link made in the editor comes out with no style and no underline', () => {
    const m = mount(docx(PLAIN));
    m.select(6, 13);
    expect(m.editor.exec({ type: 'insertHyperlink', href: 'https://example.com' }).ok).toBe(true);
    expect(m.documentXml()).toContain('<w:rStyle w:val="Hyperlink"/>');
    expect(underlined(m.word())).toBe(true);

    m.select(8);
    expect(m.editor.exec({ type: 'removeHyperlink' }).ok).toBe(true);
    const xml = m.documentXml();
    expect(xml).not.toContain('<w:hyperlink');
    expect(xml).not.toContain('rStyle');
    expect(m.container.querySelector('a.docx-hyperlink')).toBeNull();
    expect(underlined(m.word())).toBe(false);
  });

  test('keeps direct formatting on the unlinked text', () => {
    const m = mount(docx(PLAIN));
    m.select(6, 13);
    m.editor.exec({ type: 'insertHyperlink', href: 'https://example.com' });
    m.select(6, 13);
    expect(m.editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
    m.select(8);
    m.editor.exec({ type: 'removeHyperlink' });
    const xml = m.documentXml();
    expect(xml).not.toContain('rStyle');
    expect(xml).toMatch(/<w:b\/>(?:(?!<\/w:r>).)*example/s);
  });

  test('one undo brings back the link and its style', () => {
    const m = mount(docx(PLAIN));
    m.select(6, 13);
    m.editor.exec({ type: 'insertHyperlink', href: 'https://example.com' });
    m.select(8);
    m.editor.exec({ type: 'removeHyperlink' });
    expect(m.editor.exec({ type: 'undo' }).ok).toBe(true);
    const xml = m.documentXml();
    expect(xml).toContain('<w:hyperlink');
    expect(xml).toContain('<w:rStyle w:val="Hyperlink"/>');
  });
});
