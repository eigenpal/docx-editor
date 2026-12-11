// Removing a section break removes the header and footer parts that only its section used.
//
// A section names its headers and footers with `w:headerReference` (ECMA-376 §17.10.5) and
// `w:footerReference` (§17.10.2), both `CT_HdrFtrRef`, inside its `w:sectPr` (§17.6.18). Each
// reference is a relationship to a Header or Footer part (`hdr` §17.10.4, `ftr` §17.10.3).
// Deleting the break deletes that `w:sectPr`. A part that no other section references then
// describes nothing, so it leaves the package with its relationship and content type. A part
// that another section still references stays. A part the file shipped with no reference is
// not this edit's to remove, and stays as found.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const PARTS = {
  'header1.xml': ['header', 'Shared header'],
  'header2.xml': ['header', 'Second section header'],
  'header3.xml': ['header', 'Second section first page header'],
  'footer1.xml': ['footer', 'First section footer'],
  'footer2.xml': ['footer', 'Last section footer'],
  'header9.xml': ['header', 'Header with no reference'],
} as const;
const RID: Record<keyof typeof PARTS, string> = {
  'header1.xml': 'rIdH1',
  'header2.xml': 'rIdH2',
  'header3.xml': 'rIdH3',
  'footer1.xml': 'rIdF1',
  'footer2.xml': 'rIdF2',
  'header9.xml': 'rIdZ9',
};

const ref = (kind: 'header' | 'footer', type: string, id: string) =>
  `<w:${kind}Reference w:type="${type}" r:id="${id}"/>`;
const PAGE = '<w:pgSz w:w="12240" w:h="15840"/>';
const p = (text: string, sectPr = '') =>
  `<w:p>${sectPr ? `<w:pPr>${sectPr}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;

/**
 * Three sections. Section one: the shared header and its own footer. Section two: its own
 * default and first-page headers. Section three: the shared header again and its own footer.
 * `header9.xml` has a relationship and no reference.
 */
function threeSections(): Uint8Array {
  const s1 = `<w:sectPr>${ref('header', 'default', 'rIdH1')}${ref('footer', 'default', 'rIdF1')}${PAGE}</w:sectPr>`;
  const s2 = `<w:sectPr>${ref('header', 'default', 'rIdH2')}${ref('header', 'first', 'rIdH3')}${PAGE}<w:titlePg/></w:sectPr>`;
  const s3 = `<w:sectPr>${ref('header', 'default', 'rIdH1')}${ref('footer', 'default', 'rIdF2')}${PAGE}</w:sectPr>`;
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        `<Override PartName="/word/document.xml" ContentType="${WML_CT}.document.main+xml"/>` +
        Object.entries(PARTS)
          .map(
            ([name, [kind]]) =>
              `<Override PartName="/word/${name}" ContentType="${WML_CT}.${kind}+xml"/>`
          )
          .join('') +
        '</Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>` +
        p('One', s1) +
        p('Two', s2) +
        p('Three') +
        s3 +
        '</w:body></w:document>'
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        Object.entries(PARTS)
          .map(
            ([name, [kind]]) =>
              `<Relationship Id="${RID[name as keyof typeof PARTS]}" Type="${R}/${kind}" Target="${name}"/>`
          )
          .join('') +
        '</Relationships>'
    ),
  };
  for (const [name, [kind, text]] of Object.entries(PARTS)) {
    const root = kind === 'header' ? 'hdr' : 'ftr';
    files[`word/${name}`] = strToU8(
      `<w:${root} xmlns:w="${W}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:${root}>`
    );
  }
  return zipSync(files);
}

function mount(mode: 'edit' | 'suggesting' = 'edit'): DocxEditorInstance {
  const editor = createDocxEditor({
    container: document.createElement('div'),
    document: threeSections(),
    mode,
    author: 'Ada Lovelace',
    ...(mode === 'suggesting' ? { modules: [stubReviewModule()] } : {}),
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  return editor;
}

function caretAtEnd(editor: DocxEditorInstance, index: number): void {
  const id = editor.surface!.session.paragraphIds()[index]!;
  const offset = editor.surface!.session.bodyText().split('\n')[index]!.length;
  const at = { paragraphId: id, offset };
  editor.surface!.setSelection({ anchor: at, head: at });
}

/** The header and footer parts of the saved file, with their relationship and content type. */
async function furniture(editor: DocxEditorInstance) {
  const files = unzipSync(new Uint8Array(await editor.save()));
  const rels = strFromU8(files['word/_rels/document.xml.rels']!);
  const types = strFromU8(files['[Content_Types].xml']!);
  const names = Object.keys(files)
    .filter((name) => /^word\/(header|footer)\d+\.xml$/.test(name))
    .map((name) => name.slice('word/'.length))
    .sort();
  for (const name of names) {
    // Each part that stays keeps its relationship and its content type.
    expect(rels).toContain(`Target="${name}"`);
    expect(types).toContain(`PartName="/word/${name}"`);
  }
  for (const name of Object.keys(PARTS)) {
    if (names.includes(name)) continue;
    expect(rels).not.toContain(`Target="${name}"`);
    expect(types).not.toContain(`PartName="/word/${name}"`);
  }
  return names;
}

describe('removing a section break', () => {
  test('removes the footer only the removed section used, and keeps the shared header', async () => {
    const editor = mount();
    caretAtEnd(editor, 0);
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(await furniture(editor)).toEqual([
      'footer2.xml',
      'header1.xml',
      'header2.xml',
      'header3.xml',
      'header9.xml',
    ]);
  });

  test('removes every header of the removed section', async () => {
    const editor = mount();
    caretAtEnd(editor, 1);
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(await furniture(editor)).toEqual([
      'footer1.xml',
      'footer2.xml',
      'header1.xml',
      'header9.xml',
    ]);
  });

  test('Delete in front of the break removes the same parts', async () => {
    const editor = mount();
    caretAtEnd(editor, 1);
    editor.surface!.deleteForward();
    expect(editor.surface!.session.bodyText().split('\n')).toEqual(['One', 'TwoThree']);
    expect(await furniture(editor)).toEqual([
      'footer1.xml',
      'footer2.xml',
      'header1.xml',
      'header9.xml',
    ]);
  });

  test('a range deletion across both breaks removes the parts of both sections', async () => {
    const editor = mount();
    const ids = editor.surface!.session.paragraphIds();
    // From the start of the first paragraph: both paragraphs before the last go with their
    // marks and breaks (#2400). A range from inside the first paragraph keeps a mark between
    // the edge paragraphs, so it does not delete both breaks.
    editor.surface!.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 0 },
      head: { paragraphId: ids[2]!, offset: 1 },
    });
    editor.surface!.deleteBackward();
    expect(editor.surface!.session.bodyText()).toBe('hree');
    // The last section keeps the shared header and its own footer.
    expect(await furniture(editor)).toEqual(['footer2.xml', 'header1.xml', 'header9.xml']);
  });

  test('one undo step restores the break and its parts, and redo removes them again', async () => {
    const editor = mount();
    caretAtEnd(editor, 1);
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(editor.surface!.session.bodyText().split('\n')).toEqual(['One', 'Two', 'Three']);
    expect(await furniture(editor)).toEqual(Object.keys(PARTS).sort());
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(await furniture(editor)).toEqual([
      'footer1.xml',
      'footer2.xml',
      'header1.xml',
      'header9.xml',
    ]);
  });

  test('a suggested removal keeps the parts until it is accepted', async () => {
    const editor = mount('suggesting');
    caretAtEnd(editor, 1);
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(await furniture(editor)).toEqual(Object.keys(PARTS).sort());
    expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    expect(await furniture(editor)).toEqual([
      'footer1.xml',
      'footer2.xml',
      'header1.xml',
      'header9.xml',
    ]);
  });

  test('a deletion that removes no section mark keeps every part', async () => {
    const editor = mount();
    const id = editor.surface!.session.paragraphIds()[2]!;
    editor.surface!.setSelection({
      anchor: { paragraphId: id, offset: 1 },
      head: { paragraphId: id, offset: 3 },
    });
    editor.surface!.deleteBackward();
    expect(await furniture(editor)).toEqual(Object.keys(PARTS).sort());
  });
});
