// Editing an existing section break: Delete in front of it removes it, Backspace after it keeps
// it, and the commands remove it or change how the next section starts.
//
// `sectPr` (ECMA-376 §17.6.18) rides on the mark of the paragraph that ends a section, and the
// break's kind is the next section's `w:type` (§17.6.22, `ST_SectionMark` §17.18.77). Deleting
// the mark deletes the break, and the joined content takes the following section's properties.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { stubReviewModule } from './review-test-module.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-tree.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const PORTRAIT =
  '<w:pgSz w:w="12240" w:h="15840"/><w:pgNumType w:start="1"/><w:cols w:space="720"/>';
const LANDSCAPE =
  '<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:pgNumType w:start="5"/><w:cols w:num="2" w:space="720"/>';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const marked = (text: string, sect = PORTRAIT) =>
  `<w:p><w:pPr><w:sectPr>${sect}</w:sectPr></w:pPr>${text ? `<w:r><w:t>${text}</w:t></w:r>` : ''}</w:p>`;

/** Two sections: portrait "S1a S1end", then landscape two-column "S2a S2b". */
const TWO_SECTIONS = (end = 'S1end', following = LANDSCAPE) =>
  p('S1a') + marked(end) + p('S2a') + p('S2b') + `<w:sectPr>${following}</w:sectPr>`;

const containers = new WeakMap<DocxEditorInstance, HTMLElement>();

function mount(body: string, mode: 'edit' | 'suggesting' = 'edit'): DocxEditorInstance {
  const container = document.createElement('div');
  const editor = createDocxEditor({
    container,
    document: docx(body),
    mode,
    author: 'Ada Lovelace',
    // Without a review module the editor opens in editing mode, and suggesting is never tested.
    ...(mode === 'suggesting' ? { modules: [stubReviewModule()] } : {}),
  });
  if (!editor.surface) throw new Error('surface failed to mount');
  containers.set(editor, container);
  if (mode === 'suggesting' && editor.getEditingMode() !== 'suggesting') {
    throw new Error(`expected suggesting, got ${editor.getEditingMode()}`);
  }
  return editor;
}

const ids = (editor: DocxEditorInstance) => editor.surface!.session.paragraphIds();
const texts = (editor: DocxEditorInstance) => editor.surface!.session.bodyText().split('\n');
function caret(editor: DocxEditorInstance, index: number, offset: number | 'end'): void {
  const id = ids(editor)[index]!;
  const at = offset === 'end' ? texts(editor)[index]!.length : offset;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: at },
    head: { paragraphId: id, offset: at },
  });
}

/** The body XML, without paragraph ids, for exact comparison. */
const body = (editor: DocxEditorInstance) =>
  serializeOoxmlPart(editor.surface!.session.part())
    .replace(/.*<w:body>/s, '')
    .replace(/<\/w:body>.*/s, '')
    .replace(/ w14:[a-zA-Z]+="[^"]*"/g, '');

const sectionCount = (editor: DocxEditorInstance) => body(editor).split('<w:sectPr').length - 1;

describe('Delete in front of a section break removes it', () => {
  test('the paragraphs join and take the following section', () => {
    const editor = mount(TWO_SECTIONS());
    caret(editor, 1, 'end');
    editor.surface!.deleteForward();
    // The ended section's `w:sectPr` goes with its mark; the body-level one now governs all.
    expect(body(editor)).toStartWith(
      `${p('S1a')}<w:p><w:r><w:t>S1end</w:t></w:r><w:r><w:t>S2a</w:t></w:r></w:p>${p('S2b')}<w:sectPr>`
    );
    expect(body(editor)).toContain('w:orient="landscape"');
    expect(body(editor)).toContain('<w:pgNumType w:start="5"/>');
    expect(sectionCount(editor)).toBe(1);
    expect(editor.snapshot().pageSetup?.orientation).toBe('landscape');
  });

  test('an empty paragraph that holds the break disappears with it', () => {
    const editor = mount(TWO_SECTIONS(''));
    caret(editor, 1, 0);
    editor.surface!.deleteForward();
    expect(texts(editor)).toEqual(['S1a', 'S2a', 'S2b']);
    expect(sectionCount(editor)).toBe(1);
  });

  test('deleting a selection that covers the whole paragraph removes the break with it', () => {
    const editor = mount(TWO_SECTIONS());
    const [, mark, next] = ids(editor);
    editor.surface!.setSelection({
      anchor: { paragraphId: mark!, offset: 0 },
      head: { paragraphId: next!, offset: 0 },
    });
    expect(editor.surface!.deleteSelection()).toBe(true);
    expect(texts(editor)).toEqual(['S1a', 'S2a', 'S2b']);
    expect(sectionCount(editor)).toBe(1);
  });

  test('one undo step restores the break and its section', () => {
    const editor = mount(TWO_SECTIONS());
    const before = body(editor);
    caret(editor, 1, 'end');
    editor.surface!.deleteForward();
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(body(editor)).toBe(before);
  });
});

describe('Backspace after a section break keeps it', () => {
  test('it deletes the character before the break', () => {
    const editor = mount(TWO_SECTIONS());
    caret(editor, 2, 0);
    editor.surface!.deleteBackward();
    expect(sectionCount(editor)).toBe(2);
    const after = texts(editor);
    expect(after).toEqual(['S1a', 'S1en', 'S2a', 'S2b']);
    // The caret stays in front of the break, where the deletion happened.
    expect(editor.surface!.state().selection.head).toEqual({
      paragraphId: ids(editor)[1]!,
      offset: 4,
    });
  });

  test('an empty paragraph that holds the break joins the paragraph before it, break kept', () => {
    const editor = mount(TWO_SECTIONS(''));
    caret(editor, 2, 0);
    editor.surface!.deleteBackward();
    const after = texts(editor);
    expect(after).toEqual(['S1a', 'S2a', 'S2b']);
    // "S1a" now ends the first section.
    expect(body(editor).startsWith('<w:p><w:pPr><w:sectPr>')).toBe(true);
    expect(sectionCount(editor)).toBe(2);
  });

  test('suggesting mode proposes the deletion before the break, not the break', () => {
    const editor = mount(TWO_SECTIONS(), 'suggesting');
    caret(editor, 2, 0);
    editor.surface!.deleteBackward();
    expect(body(editor)).toContain('<w:delText>d</w:delText>');
    expect(sectionCount(editor)).toBe(2);
  });
});

describe('snapshot().sectionBreak names the break at the end of the selection paragraph', () => {
  test('next page, continuous, and none away from a break', () => {
    const editor = mount(TWO_SECTIONS());
    caret(editor, 1, 'end');
    expect(editor.snapshot().sectionBreak).toBe('nextPage');
    caret(editor, 1, 0);
    expect(editor.snapshot().sectionBreak).toBe('nextPage');
    // A paragraph in the same section that does not end it names no break.
    caret(editor, 0, 0);
    expect(editor.snapshot().sectionBreak).toBeNull();
    caret(editor, 2, 0);
    expect(editor.snapshot().sectionBreak).toBeNull();
    const continuous = mount(TWO_SECTIONS('S1end', `<w:type w:val="continuous"/>${LANDSCAPE}`));
    caret(continuous, 1, 0);
    expect(continuous.snapshot().sectionBreak).toBe('continuous');
  });
});

describe('removeSectionBreak', () => {
  test('removes the break at the end of the selection paragraph, as Delete does', () => {
    const editor = mount(TWO_SECTIONS());
    caret(editor, 1, 1);
    expect(editor.can({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(sectionCount(editor)).toBe(1);
    expect(texts(editor)).toEqual(['S1a', 'S1endS2a', 'S2b']);
    expect(editor.snapshot().sectionBreak).toBeNull();
  });

  test('refuses with notFound away from a break, and changes nothing', () => {
    const editor = mount(TWO_SECTIONS());
    caret(editor, 0, 0);
    const before = body(editor);
    expect(editor.can({ type: 'removeSectionBreak' })).toMatchObject({
      ok: false,
      code: 'notFound',
    });
    expect(editor.exec({ type: 'removeSectionBreak' })).toMatchObject({
      ok: false,
      code: 'notFound',
    });
    expect(body(editor)).toBe(before);
  });

  test('removes a break that a table follows, joining its paragraph into the first cell', () => {
    const table =
      '<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const editor = mount(
      p('S1a') + marked('S1end') + table + p('S2b') + `<w:sectPr>${LANDSCAPE}</w:sectPr>`
    );
    caret(editor, 1, 0);
    expect(editor.can({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
    expect(sectionCount(editor)).toBe(1);
    expect(texts(editor)).toEqual(['S1a', 'S1endcell', 'S2b']);
  });

  test('refuses a break before a table whose first cell starts with a nested table', () => {
    const inner =
      '<w:tbl><w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>in</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const table = `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${inner}<w:p/></w:tc></w:tr></w:tbl>`;
    const editor = mount(
      p('S1a') + marked('S1end') + table + p('S2b') + `<w:sectPr>${LANDSCAPE}</w:sectPr>`
    );
    caret(editor, 1, 0);
    expect(editor.can({ type: 'removeSectionBreak' })).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(false);
    expect(sectionCount(editor)).toBe(2);
  });

  test('suggesting mode proposes the paragraph mark deletion; accepting removes the break', () => {
    const editor = mount(TWO_SECTIONS(), 'suggesting');
    caret(editor, 1, 0);
    expect(editor.exec({ type: 'removeSectionBreak' }).ok).toBe(true);
    // Pending: the break is still there, its mark proposed for deletion.
    expect(sectionCount(editor)).toBe(2);
    expect(body(editor)).toMatch(/<w:rPr><w:del [^>]*\/><\/w:rPr><w:sectPr>/);
    expect(editor.exec({ type: 'acceptAllRevisions' }).ok).toBe(true);
    expect(sectionCount(editor)).toBe(1);
  });

  test('rejecting the proposal keeps the break', () => {
    const editor = mount(TWO_SECTIONS(), 'suggesting');
    caret(editor, 1, 0);
    editor.exec({ type: 'removeSectionBreak' });
    expect(editor.exec({ type: 'rejectAllRevisions' }).ok).toBe(true);
    expect(sectionCount(editor)).toBe(2);
    expect(body(editor)).not.toContain('<w:del ');
  });
});

describe('setSectionBreakType', () => {
  test('writes w:type on the section after the break, and undo restores it', () => {
    const editor = mount(TWO_SECTIONS());
    caret(editor, 1, 0);
    expect(editor.exec({ type: 'setSectionBreakType', breakType: 'continuous' }).ok).toBe(true);
    expect(editor.snapshot().sectionBreak).toBe('continuous');
    // On the FOLLOWING section, which is the body-level one here.
    expect(body(editor)).toMatch(/<\/w:p><w:sectPr><w:type w:val="continuous"\/>/);
    expect(editor.exec({ type: 'setSectionBreakType', breakType: 'nextPage' }).ok).toBe(true);
    expect(body(editor)).not.toContain('<w:type');
    editor.exec({ type: 'undo' });
    expect(editor.snapshot().sectionBreak).toBe('continuous');
  });

  test('the same kind is a successful no-op', () => {
    const editor = mount(TWO_SECTIONS());
    caret(editor, 1, 0);
    const before = body(editor);
    expect(editor.exec({ type: 'setSectionBreakType', breakType: 'nextPage' }).ok).toBe(true);
    expect(body(editor)).toBe(before);
  });

  test('a continuous break lays the next section out on the same page', () => {
    const editor = mount(TWO_SECTIONS('S1end', PORTRAIT));
    const pages = () =>
      editor.surface!.state().layout?.pages.length ?? editor.snapshot().page.total;
    expect(editor.snapshot().page.total).toBe(2);
    caret(editor, 1, 0);
    editor.exec({ type: 'setSectionBreakType', breakType: 'continuous' });
    expect(pages()).toBe(1);
  });

  test('refuses in suggesting mode and away from a break', () => {
    const suggesting = mount(TWO_SECTIONS(), 'suggesting');
    caret(suggesting, 1, 0);
    expect(suggesting.can({ type: 'setSectionBreakType', breakType: 'continuous' })).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    const editor = mount(TWO_SECTIONS());
    caret(editor, 0, 0);
    expect(editor.can({ type: 'setSectionBreakType', breakType: 'continuous' })).toMatchObject({
      ok: false,
      code: 'notFound',
    });
  });

  test('refuses an unknown kind as invalid arguments', () => {
    const editor = mount(TWO_SECTIONS());
    caret(editor, 1, 0);
    expect(
      editor.can({ type: 'setSectionBreakType', breakType: 'evenPage' as 'continuous' })
    ).toMatchObject({ ok: false, code: 'invalidArgs' });
  });
});

describe('formatting marks show each section break with its kind', () => {
  const labels = (editor: DocxEditorInstance) =>
    // The editing surface paints furniture text as generated content from this attribute.
    [...containers.get(editor)!.querySelectorAll<HTMLElement>('.docx-break-mark-label')].map(
      (el) => el.dataset.docxMarkerText
    );

  test('after text, on an empty paragraph, and after a type change', () => {
    for (const end of ['S1end', '']) {
      const editor = mount(TWO_SECTIONS(end));
      expect(labels(editor)).toEqual([]);
      editor.exec({ type: 'toggleParagraphMarks' });
      expect(labels(editor)).toEqual(['Section break (next page)']);
      caret(editor, 1, 0);
      editor.exec({ type: 'setSectionBreakType', breakType: 'continuous' });
      expect(labels(editor)).toEqual(['Section break (continuous)']);
      editor.exec({ type: 'removeSectionBreak' });
      expect(labels(editor)).toEqual([]);
    }
  });
});
