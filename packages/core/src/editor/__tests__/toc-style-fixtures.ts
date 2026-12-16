import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';
export const STYLE_REL =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';

export function docx(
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
export const HEADINGS = heading(1, 'Introduction') + heading(2, 'Details');

export async function documentXml(editor: ReturnType<typeof createDocxEditor>): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** The `w:pPr` of each paragraph styled `TOC1`…`TOC9`. */
export function tocRowProperties(xml: string): string[] {
  return [...xml.matchAll(/<w:pPr><w:pStyle w:val="TOC\d"\/>.*?<\/w:pPr>/g)].map(
    (match) => match[0]
  );
}

export async function stylesXml(editor: ReturnType<typeof createDocxEditor>): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/styles.xml']!);
}

export function tocStyles(xml: string): Record<string, string> {
  const styles: Record<string, string> = {};
  for (const match of xml.matchAll(/<w:style [^>]*w:styleId="(TOC\d)"[^>]*>.*?<\/w:style>/g)) {
    styles[match[1]!] = match[0];
  }
  return styles;
}

export function mount(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container });
  editor.load(bytes);
  return { editor, container };
}

export const opening =
  '<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-2" \\h </w:instrText><w:fldChar w:fldCharType="separate"/></w:r>';
export const closing = '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
export function openLevelEditor(container: HTMLElement) {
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

export const savedLevels =
  '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr>' +
  opening +
  '<w:r><w:t>Introduction</w:t></w:r></w:p>' +
  '<w:p><w:pPr><w:pStyle w:val="TOC2"/></w:pPr><w:r><w:t>Details</w:t></w:r></w:p>' +
  closing +
  HEADINGS;
