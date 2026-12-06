// Removing a section break keeps the headers and footers the following section inherited.
//
// A section that omits a `w:headerReference` (ECMA-376 §17.10.5) or `w:footerReference`
// (§17.10.2) inherits it from the previous section. Removing the break removes the previous
// section's `w:sectPr` (§17.6.18). When the following section has no reference of its own, the
// removed section's references move to it, every variant at once (`titlePg` §17.10.6,
// `evenAndOddHeaders` §17.10.1). When it has one of its own, it keeps exactly its own references.
// The following section's page setup wins in both cases.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** Part name (without `.xml`) to its kind and text. */
const PARTS = {
  header1: ['header', 'Header one'],
  footer1: ['footer', 'Footer one'],
  header2: ['header', 'Header two'],
  footer2: ['footer', 'Footer two'],
  header3: ['header', 'First header one'],
  header4: ['header', 'Even header one'],
} as const;
type PartName = keyof typeof PARTS;

const PORTRAIT =
  '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
const LANDSCAPE =
  '<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgMar w:top="1080" w:right="1080" w:bottom="1080" w:left="1080" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:num="2" w:space="720"/>';

interface Section {
  readonly refs?: ReadonlyArray<readonly [PartName, 'default' | 'first' | 'even']>;
  readonly titlePg?: boolean;
  readonly page?: string;
}

const sectPr = (section: Section) =>
  '<w:sectPr>' +
  (section.refs ?? [])
    .map(([name, type]) => `<w:${PARTS[name][0]}Reference w:type="${type}" r:id="rId_${name}"/>`)
    .join('') +
  (section.page ?? PORTRAIT) +
  (section.titlePg ? '<w:titlePg/>' : '') +
  '</w:sectPr>';

const paragraph = (text: string, section?: Section) =>
  `<w:p>${section ? `<w:pPr>${sectPr(section)}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;

/** Two paragraphs per section; the last section's properties are the body's. */
function docx(sections: readonly Section[], evenAndOdd = false, rawBody?: string): Uint8Array {
  let body = rawBody ?? '';
  if (rawBody === undefined)
    sections.forEach((section, index) => {
      const last = index === sections.length - 1;
      body += paragraph(`S${index + 1}a`);
      body += paragraph(`S${index + 1}b`, last ? undefined : section);
      if (last) body += sectPr(section);
    });
  const names = Object.keys(PARTS) as PartName[];
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${WML_CT}.document.main+xml"/>` +
        `<Override PartName="/word/settings.xml" ContentType="${WML_CT}.settings+xml"/>` +
        names
          .map(
            (name) =>
              `<Override PartName="/word/${name}.xml" ContentType="${WML_CT}.${PARTS[name][0]}+xml"/>`
          )
          .join('') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
    ),
    'word/settings.xml': strToU8(
      `<w:settings xmlns:w="${W}">${evenAndOdd ? '<w:evenAndOddHeaders/>' : ''}</w:settings>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rIdSettings" Type="${R}/settings" Target="settings.xml"/>` +
        names
          .map(
            (name) =>
              `<Relationship Id="rId_${name}" Type="${R}/${PARTS[name][0]}" Target="${name}.xml"/>`
          )
          .join('') +
        '</Relationships>'
    ),
  };
  for (const name of names) {
    const [kind, text] = PARTS[name];
    const root = kind === 'header' ? 'hdr' : 'ftr';
    files[`word/${name}.xml`] = strToU8(
      `<w:${root} xmlns:w="${W}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${root}>`
    );
  }
  return zipSync(files);
}

const mounted: Array<{ editor: DocxEditorInstance; container: HTMLElement }> = [];
afterEach(() => {
  for (const { editor, container } of mounted.splice(0)) {
    editor.destroy();
    container.remove();
  }
});

function mount(bytes: Uint8Array, mode: 'edit' | 'suggesting' = 'edit'): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const editor = createDocxEditor({
    container,
    document: bytes,
    mode,
    author: 'Ada Lovelace',
    ...(mode === 'suggesting' ? { modules: [stubReviewModule()] } : {}),
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  mounted.push({ editor, container });
  return editor;
}

/** Put the caret in front of the break that ends section `section` (1-based). */
function caretBeforeBreak(editor: DocxEditorInstance, section: number): void {
  const index = section * 2 - 1;
  const id = editor.surface!.session.paragraphIds()[index]!;
  const offset = editor.surface!.session.bodyText().split('\n')[index]!.length;
  const at = { paragraphId: id, offset };
  editor.surface!.setSelection({ anchor: at, head: at });
}

/**
 * Each saved section's references as `type:text`, in order, with its page orientation. The text
 * is the referenced part's, so the result does not depend on relationship ids.
 */
async function savedSections(editor: DocxEditorInstance): Promise<string[]> {
  const files = unzipSync(new Uint8Array(await editor.save()));
  const documentXml = strFromU8(files['word/document.xml']!);
  const rels = strFromU8(files['word/_rels/document.xml.rels']!);
  const textOf = (id: string): string => {
    const record = new RegExp(`<Relationship\\b[^>]*\\bId="${id}"[^>]*>`).exec(rels)?.[0] ?? '';
    const target = /Target="([^"]+)"/.exec(record)?.[1];
    const xml = target ? files[`word/${target}`] : undefined;
    if (!xml) return 'missing';
    return [...strFromU8(xml).matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)]
      .map((m) => m[1])
      .join('');
  };
  return [...documentXml.matchAll(/<w:sectPr\b[^>]*>([\s\S]*?)<\/w:sectPr>/g)].map(([, inner]) => {
    // Attribute order is the serializer's, so each attribute is read on its own.
    const refs = [...inner!.matchAll(/<w:(header|footer)Reference\b([^>]*)>/g)].map(
      ([, kind, attributes]) => {
        const type = /w:type="(\w+)"/.exec(attributes!)?.[1];
        const id = /r:id="([^"]+)"/.exec(attributes!)?.[1] ?? '';
        return `${kind}.${type}:${textOf(id)}`;
      }
    );
    const landscape = /w:orient="landscape"/.test(inner!) ? ' [landscape]' : '';
    return refs.join(' ') + landscape;
  });
}

/** The header and footer text painted on each page. */
function paintedFurniture(editor: DocxEditorInstance, container: Element): string[] {
  const pages = editor.surface!.layout().pages.length;
  return Array.from({ length: pages }, (_, index) =>
    [...container.querySelectorAll(`[data-page-index="${index}"] [data-docx-hf]`)]
      .map((band) => band.textContent ?? '')
      .filter((text) => text.length > 0)
      .join(' | ')
  );
}

const HF1 = [
  ['header1', 'default'],
  ['footer1', 'default'],
] as const;

describe('removing a section break keeps inherited headers and footers', () => {
  test('Delete moves the references to a following section that inherits them all', async () => {
    const editor = mount(docx([{ refs: HF1 }, {}]));
    const container = mounted.at(-1)!.container;
    caretBeforeBreak(editor, 1);
    editor.surface!.deleteForward();
    expect(editor.surface!.session.bodyText().split('\n')).toEqual(['S1a', 'S1bS2a', 'S2b']);
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
    ]);
    for (const page of paintedFurniture(editor, container)) {
      expect(page).toBe('Header one | Footer one');
    }
  });

  test('the removeSectionBreak command does the same, and undo and redo restore each state', async () => {
    const editor = mount(docx([{ refs: HF1 }, {}]));
    caretBeforeBreak(editor, 1);
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
    ]);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
      '',
    ]);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
    ]);
  });

  test('a following section with a reference of its own keeps only its own references', async () => {
    const editor = mount(docx([{ refs: HF1 }, { refs: [['header2', 'default']] }]));
    caretBeforeBreak(editor, 1);
    editor.surface!.deleteForward();
    expect(await savedSections(editor)).toEqual(['header.default:Header two']);
  });

  test('first-page and even-page references move with the default ones', async () => {
    const editor = mount(
      docx(
        [
          {
            refs: [...HF1, ['header3', 'first'], ['header4', 'even']],
            titlePg: true,
          },
          {},
        ],
        true
      )
    );
    caretBeforeBreak(editor, 1);
    editor.surface!.deleteForward();
    // The following section states no `w:titlePg`, and its page setup wins.
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one header.first:First header one header.even:Even header one',
    ]);
  });

  test('the following section keeps its own page setup', async () => {
    const editor = mount(docx([{ refs: HF1, page: LANDSCAPE }, {}]));
    caretBeforeBreak(editor, 1);
    editor.surface!.deleteForward();
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
    ]);
  });

  test('a removed section that inherits passes nothing on, so the next one still inherits', async () => {
    const editor = mount(docx([{ refs: HF1 }, {}, {}]));
    caretBeforeBreak(editor, 2);
    editor.surface!.deleteForward();
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
      '',
    ]);
  });

  test('the middle section of three takes the first section references', async () => {
    const editor = mount(docx([{ refs: HF1 }, {}, { refs: [['header2', 'default']] }]));
    const container = mounted.at(-1)!.container;
    caretBeforeBreak(editor, 1);
    editor.surface!.deleteForward();
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
      'header.default:Header two',
    ]);
    // The last section keeps its own header and still inherits the footer.
    expect(paintedFurniture(editor, container).at(-1)).toBe('Header two | Footer one');
  });

  test('a range deletion across two breaks composes the removals', async () => {
    const editor = mount(docx([{ refs: HF1 }, {}, {}]));
    const ids = editor.surface!.session.paragraphIds();
    editor.surface!.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 0 },
      head: { paragraphId: ids[4]!, offset: 1 },
    });
    editor.surface!.deleteBackward();
    expect(editor.surface!.session.bodyText().split('\n')).toEqual(['3a', 'S3b']);
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
    ]);
  });

  test('Backspace after the break keeps the break and its references', async () => {
    const editor = mount(docx([{ refs: HF1 }, {}]));
    const id = editor.surface!.session.paragraphIds()[2]!;
    const at = { paragraphId: id, offset: 0 };
    editor.surface!.setSelection({ anchor: at, head: at });
    editor.surface!.deleteBackward();
    expect(editor.surface!.session.bodyText().split('\n')).toEqual(['S1a', 'S1', 'S2a', 'S2b']);
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
      '',
    ]);
  });

  test('a suggested removal keeps the break until it is accepted, then moves the references', async () => {
    const editor = mount(docx([{ refs: HF1 }, {}]), 'suggesting');
    caretBeforeBreak(editor, 1);
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
      '',
    ]);
    expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
    ]);
  });

  test('a body with no section properties of its own gets them, holding the references', async () => {
    const body = paragraph('S1a') + paragraph('S1b', { refs: HF1 }) + paragraph('S2a');
    const editor = mount(docx([], false, body));
    caretBeforeBreak(editor, 1);
    editor.surface!.deleteForward();
    expect(editor.surface!.session.bodyText().split('\n')).toEqual(['S1a', 'S1bS2a']);
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
    ]);
  });

  test('removing a locked control that holds the break keeps the references', async () => {
    const control =
      '<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>' +
      paragraph('S1a') +
      paragraph('S1b', { refs: HF1 }) +
      '</w:sdtContent></w:sdt>';
    const body = paragraph('Lead') + control + paragraph('S2a') + sectPr({});
    const editor = mount(docx([], false, body));
    const ids = editor.surface!.session.paragraphIds();
    expect(editor.surface!.session.bodyText().split('\n')).toEqual(['Lead', 'S1a', 'S1b', 'S2a']);
    editor.surface!.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 2 },
      head: { paragraphId: ids[3]!, offset: 1 },
    });
    editor.surface!.deleteBackward();
    expect(editor.surface!.session.bodyText()).not.toContain('S1b');
    expect(await savedSections(editor)).toEqual([
      'header.default:Header one footer.default:Footer one',
    ]);
  });
});
