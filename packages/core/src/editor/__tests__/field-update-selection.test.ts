// The `updateFields` command keeps the selection. It writes REF results (ECMA-376 Part 1,
// §17.16.5.51) and rebuilds a dirty TOC (§17.16.5.68) in the body, and it never writes the PAGE
// fields (§17.16.5.44) of the header and footer parts (§11.3.9, §11.3.6; `CT_HdrFtr`,
// §17.10.4, §17.10.3). The caret stays at the field in the body, the repaint shows it there,
// and undo restores the selection the update started from, not the table of contents.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { paragraphTextOf } from '@docx-editor.dev/core/store';
import { cellAddressAt, cellSelectionBetween } from '../../layout/semantic-cell-selection.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const field = (instr: string, result: string, dirty = false) =>
  `<w:r><w:fldChar w:fldCharType="begin"${dirty ? ' w:dirty="true"' : ''}/></w:r>` +
  `<w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r>` +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  (result ? `<w:r><w:t>${result}</w:t></w:r>` : '') +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inner: string, style = '') =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inner}</w:p>`;

/** A dirty table of contents with no rows, as converters write it. */
const TOC = p(field('TOC \\o "1-1" \\h \\z \\u', '', true));
/** A dirty table of contents with two stale rows that the update replaces. */
const TOC_ROWS =
  p(
    '<w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r>' +
      '<w:r><w:instrText xml:space="preserve"> TOC \\o "1-1" \\h </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      run('Old row') +
      '<w:r><w:tab/></w:r>' +
      run('9')
  ) +
  p(run('Second row') + '<w:r><w:tab/></w:r>' + run('9')) +
  p('<w:r><w:fldChar w:fldCharType="end"/></w:r>');
const FILLER = p(run('Filler text.')).repeat(4);
/** The paragraph with the stale REF: "See " (4), the field atom, " end". */
const REF_LINE = p(`${run('See ')}${field('REF QaPolicyName', 'OLD NAME', true)}${run(' end')}`);
const FIELD_START = 4;
const cell = (text: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${p(run(text))}</w:tc>`;
const TABLE =
  '<w:tbl><w:tblPr><w:tblW w:w="8000" w:type="dxa"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="4000"/></w:tblGrid>' +
  `<w:tr>${cell('Cell A')}${cell('Cell B')}</w:tr></w:tbl>`;

/** Headers and footers with PAGE fields, a heading, the REF target, and the stale REF last. */
function docx(withToc: boolean | 'rows', withTable = false, headings = true): Uint8Array {
  const body =
    (withToc === 'rows' ? TOC_ROWS : withToc ? TOC : '') +
    p(run('Heading'), headings ? 'Heading1' : '') +
    p(
      `<w:bookmarkStart w:id="1" w:name="QaPolicyName"/>${run('NEW NAME')}<w:bookmarkEnd w:id="1"/>`
    ) +
    FILLER +
    (withTable ? TABLE : '') +
    REF_LINE;
  return pack(body);
}

/** A package with `body`, a style part, and a header and a footer with PAGE fields. */
function pack(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        `<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/>` +
        `<Override PartName="/word/styles.xml" ContentType="${WML}.styles+xml"/>` +
        `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/>` +
        `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/></Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}">` +
        `<Relationship Id="rIdS" Type="${R}/styles" Target="styles.xml"/>` +
        `<Relationship Id="rIdH" Type="${R}/header" Target="header1.xml"/>` +
        `<Relationship Id="rIdF" Type="${R}/footer" Target="footer1.xml"/></Relationships>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}">` +
        '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
        '</w:styles>'
    ),
    'word/header1.xml': strToU8(
      `<w:hdr xmlns:w="${W}">${p(run('Page ') + field('PAGE', '1'))}</w:hdr>`
    ),
    'word/footer1.xml': strToU8(`<w:ftr xmlns:w="${W}">${p(field('PAGE', '1'))}</w:ftr>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body>${body}<w:sectPr>` +
        '<w:headerReference w:type="default" r:id="rIdH"/>' +
        '<w:footerReference w:type="default" r:id="rIdF"/></w:sectPr></w:body></w:document>'
    ),
  });
}

const mounted: HTMLElement[] = [];
function mount(bytes: Uint8Array): DocxEditorInstance {
  const container = document.createElement('div');
  document.body.appendChild(container);
  mounted.push(container);
  return createDocxEditor({ container, document: bytes });
}
afterEach(() => {
  for (const container of mounted.splice(0)) container.remove();
});

async function xmlOf(editor: DocxEditorInstance): Promise<string> {
  return strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
}

/** A caret at the start of the stale REF field, in the last body paragraph. */
function caretAtField(editor: DocxEditorInstance) {
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds().at(-1)!;
  const at = { paragraphId, offset: FIELD_START };
  surface.setSelection({ anchor: at, head: at });
  return surface.state().selection;
}

/** The painted paragraph id that holds the native selection, or null. */
function domSelectionParagraph(): string | null {
  const anchor = document.getSelection()?.anchorNode ?? null;
  const element = anchor?.nodeType === 3 ? anchor.parentElement : (anchor as Element | null);
  return element?.closest('[data-paragraph-id]')?.getAttribute('data-paragraph-id') ?? null;
}

describe('updateFields keeps the selection', () => {
  for (const withToc of [false, true]) {
    const name = withToc ? 'with a table of contents' : 'without a table of contents';
    test(`a document update keeps the caret at the field and undo restores it, ${name}`, async () => {
      const editor = mount(docx(withToc));
      const surface = editor.surface!;
      const before = caretAtField(editor);

      expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: true });
      expect(await xmlOf(editor)).not.toContain('OLD NAME');
      expect(surface.state().selection).toEqual(before);
      expect(surface.storyScope()).toEqual({ kind: 'body' });
      // The repaint writes the model selection into the pages: no stale native caret is left
      // for a later `selectionchange` to read back into the header.
      expect(domSelectionParagraph()).toBe(before.head.paragraphId);

      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
      expect(await xmlOf(editor)).toContain('OLD NAME');
      expect(surface.state().selection).toEqual(before);
      expect(surface.storyScope()).toEqual({ kind: 'body' });
      editor.destroy();
    });
  }

  test('an update of the field at the caret keeps the caret and undo restores it', async () => {
    const editor = mount(docx(true));
    const surface = editor.surface!;
    const before = caretAtField(editor);

    expect(editor.exec({ type: 'updateFields' })).toMatchObject({ ok: true });
    expect(await xmlOf(editor)).not.toContain('OLD NAME');
    expect(surface.state().selection).toEqual(before);

    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(surface.state().selection).toEqual(before);
    editor.destroy();
  });

  test('a TOC that a right-click named earlier does not take the caret from the field', async () => {
    const editor = mount(docx(true));
    const surface = editor.surface!;
    const before = caretAtField(editor);
    // A right-click on the table of contents names it, and the caret stays at the field.
    const tocParagraph = surface.session.paragraphIds()[0]!;
    const painted = document.querySelector(`[data-paragraph-id="${tocParagraph}"]`)!;
    painted.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(editor.snapshot().tocContext).not.toBeNull();
    expect(surface.state().selection).toEqual(before);

    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: true });
    expect(await xmlOf(editor)).not.toContain('OLD NAME');
    expect(surface.state().selection).toEqual(before);
    editor.destroy();
  });

  test('a range across paragraphs stays, and undo keeps it', () => {
    const editor = mount(docx(true));
    const surface = editor.surface!;
    const ids = surface.session.paragraphIds();
    const range = {
      anchor: { paragraphId: ids.at(-3)!, offset: 2 },
      head: { paragraphId: ids.at(-1)!, offset: FIELD_START + 1 },
    };
    surface.setSelection(range);

    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: true });
    expect(surface.state().selection).toEqual(range);
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(surface.state().selection).toEqual(range);
    editor.destroy();
  });

  test('a caret in a header stays in the header story', () => {
    const editor = mount(docx(false));
    const surface = editor.surface!;
    expect(surface.setActiveScope({ kind: 'headerFooter', rId: 'rIdH' })).toBe(true);
    const scope = surface.storyScope();
    expect(scope).toMatchObject({ kind: 'headerFooter' });
    const headerParagraph = surface.state().selection.head.paragraphId;
    const at = { paragraphId: headerParagraph, offset: 2 };
    surface.setSelection({ anchor: at, head: at });
    const before = surface.state().selection;

    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: true });
    expect(surface.state().selection).toEqual(before);
    expect(surface.storyScope()).toEqual(scope);
    editor.destroy();
  });

  test('a cell selection stays', () => {
    const editor = mount(docx(false, true));
    const surface = editor.surface!;
    const layout = surface.layout();
    const cellParagraph = (text: string) =>
      surface.session
        .paragraphIds()
        .find((id) => paragraphTextOf(surface.session.part(), id) === text)!;
    surface.setCellSelection(
      cellSelectionBetween(
        layout,
        cellAddressAt(layout, cellParagraph('Cell A'))!,
        cellAddressAt(layout, cellParagraph('Cell B'))!
      )
    );
    const cells = surface.state().cellSelection;
    expect(cells).not.toBeNull();

    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: true });
    expect(surface.state().cellSelection).toEqual(cells);
    editor.destroy();
  });

  test('a format armed at the caret stays armed', () => {
    const editor = mount(docx(false));
    const surface = editor.surface!;
    const paragraphId = surface.session.paragraphIds().at(-1)!;
    // At a word edge, so Bold arms the caret instead of formatting the word.
    const at = { paragraphId, offset: FIELD_START };
    surface.setSelection({ anchor: at, head: at });
    surface.toggleRunProperty('b');
    expect(surface.state().pendingFormat).toEqual([{ localName: 'b' }]);

    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: true });
    expect(surface.state().pendingFormat).toEqual([{ localName: 'b' }]);
    expect(surface.state().selection.head).toEqual(at);
    editor.destroy();
  });

  test('a caret in the replaced rows moves to the first new row, and undo returns it', () => {
    const editor = mount(docx('rows'));
    const surface = editor.surface!;
    const row = paragraphWithText(editor, 'Second row\t9');
    const at = { paragraphId: row, offset: 2 };
    surface.setSelection({ anchor: at, head: at });
    const before = surface.state().selection;

    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: true });
    const { anchor, head } = surface.state().selection;
    expect(head).toEqual(anchor);
    expect(textOf(editor, head.paragraphId)).toStartWith('Heading');
    expect(surface.session.paragraphIds()).toContain(head.paragraphId);

    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(surface.state().selection).toEqual(before);
    editor.destroy();
  });

  test('a range with its anchor in the replaced rows leaves no end in a removed paragraph', () => {
    const editor = mount(docx('rows'));
    const surface = editor.surface!;
    const row = paragraphWithText(editor, 'Second row\t9');
    const field = surface.session.paragraphIds().at(-1)!;
    surface.setSelection({
      anchor: { paragraphId: row, offset: 2 },
      head: { paragraphId: field, offset: FIELD_START },
    });

    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({ ok: true });
    const { anchor, head } = surface.state().selection;
    const ids = surface.session.paragraphIds();
    expect(ids).toContain(anchor.paragraphId);
    expect(ids).toContain(head.paragraphId);
    expect(textOf(editor, head.paragraphId)).toStartWith('Heading');
    editor.destroy();
  });
});

function textOf(editor: DocxEditorInstance, paragraphId: string): string {
  return paragraphTextOf(editor.surface!.session.part(), paragraphId);
}

function paragraphWithText(editor: DocxEditorInstance, text: string): string {
  const id = editor.surface!.session.paragraphIds().find((each) => textOf(editor, each) === text);
  if (!id) throw new Error(`no paragraph ${text}`);
  return id;
}

describe('updateFields next to a table of contents with no rows', () => {
  for (const command of ['updateFields', 'refreshToc'] as const) {
    test(`${command}: a caret in rows that rebuild to none goes next to the table`, () => {
      // No paragraph has a heading style, so the rebuilt table has no row to take the caret.
      const editor = mount(docx('rows', false, false));
      const surface = editor.surface!;
      const row = paragraphWithText(editor, 'Second row\t9');
      const at = { paragraphId: row, offset: 2 };
      surface.setSelection({ anchor: at, head: at });
      const before = surface.state().selection;

      const exec =
        command === 'updateFields'
          ? editor.exec({ type: 'updateFields', scope: 'document' })
          : editor.exec({ type: 'refreshToc' });
      expect(exec).toMatchObject({ ok: true });
      const { anchor, head } = surface.state().selection;
      expect(surface.session.paragraphIds()).toContain(anchor.paragraphId);
      expect(surface.session.paragraphIds()).toContain(head.paragraphId);
      expect(textOf(editor, head.paragraphId)).toBe('Heading');
      expect(editor.exec({ type: 'insertText', text: 'X' })).toMatchObject({ ok: true });
      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });

      expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
      expect(surface.state().selection).toEqual(before);
      editor.destroy();
    });
  }
});

/** Make the session refuse the transactions that `refuses` names, with `reason`. */
function refuseApply(
  editor: DocxEditorInstance,
  refuses: (ops: readonly { readonly op: string }[]) => boolean,
  reason: string
): void {
  const session = editor.surface!.session;
  const original = session.applyTreeOps.bind(session);
  session.applyTreeOps = (ops, ...rest) =>
    refuses(ops)
      ? { committed: false, rejected: true, opCount: 0, reason }
      : original(ops, ...rest);
}

describe('updateFields with a refused part', () => {
  test('the TOC rebuild lands and the field write is refused: success, with the reason', async () => {
    const editor = mount(docx(true));
    const surface = editor.surface!;
    const before = caretAtField(editor);
    const reason = 'the field write is refused here';
    refuseApply(editor, (ops) => ops.some((op) => op.op === 'refreshFieldResults'), reason);
    expect(editor.snapshot().fieldUpdate?.requested).toBe(true);

    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({
      ok: true,
      changed: true,
    });
    const xml = await xmlOf(editor);
    expect(xml).toContain('OLD NAME');
    expect(xml).toContain('w:anchor="_Toc');
    expect(surface.state().lastRejection).toBe(reason);
    expect(surface.state().selection).toEqual(before);
    // The update answered the request, so the notice goes.
    expect(editor.snapshot().fieldUpdate?.requested).toBe(false);

    // One undo step takes the rebuild back.
    expect(editor.exec({ type: 'undo' })).toMatchObject({ ok: true });
    expect(await xmlOf(editor)).not.toContain('w:anchor="_Toc');
    expect(surface.state().selection).toEqual(before);
    editor.destroy();
  });

  test('every write refused: failure, with the reason, and nothing changed', async () => {
    const editor = mount(docx(false));
    const surface = editor.surface!;
    const before = caretAtField(editor);
    const reason = 'every write is refused here';
    refuseApply(editor, () => true, reason);
    const xml = await xmlOf(editor);

    expect(editor.exec({ type: 'updateFields', scope: 'document' })).toMatchObject({
      ok: false,
      reason,
    });
    expect(surface.state().lastRejection).toBe(reason);
    expect(await xmlOf(editor)).toBe(xml);
    expect(surface.state().selection).toEqual(before);
    editor.destroy();
  });
});

describe('a TOC that rebuilds to no rows, at the edges of the body', () => {
  const control = (inner: string) =>
    '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>' +
    `<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
  const layouts = [
    // At the end of the body: the end of the paragraph before the table.
    { name: 'at the end of the body', body: p(run('Intro text')) + TOC_ROWS, text: 'Intro text' },
    // The whole body: the end of the table's own closing paragraph.
    { name: 'as the whole body', body: TOC_ROWS, text: null },
    // In a content control: the next paragraph after the control.
    {
      name: 'in a content control',
      body: control(TOC_ROWS) + p(run('After text')),
      text: 'After text',
    },
  ];
  for (const layout of layouts) {
    for (const command of ['updateFields', 'refreshToc'] as const) {
      test(`${command}, ${layout.name}: the caret leaves the removed rows`, () => {
        const editor = mount(pack(layout.body));
        const surface = editor.surface!;
        const row = paragraphWithText(editor, 'Second row\t9');
        const at = { paragraphId: row, offset: 2 };
        surface.setSelection({ anchor: at, head: at });

        const exec =
          command === 'updateFields'
            ? editor.exec({ type: 'updateFields', scope: 'document' })
            : editor.exec({ type: 'refreshToc' });
        expect(exec).toMatchObject({ ok: true });
        const { anchor, head } = surface.state().selection;
        expect(head).toEqual(anchor);
        expect(surface.session.paragraphIds()).toContain(head.paragraphId);
        expect(surface.session.paragraphIds()).not.toContain(row);
        if (layout.text !== null) {
          expect(textOf(editor, head.paragraphId)).toBe(layout.text);
          expect(head.offset).toBe(layout.name === 'at the end of the body' ? 10 : 0);
        }
        expect(editor.exec({ type: 'insertText', text: 'X' })).toMatchObject({ ok: true });
        editor.destroy();
      });
    }
  }
});

// A SEQ field (§17.16.5.56) can be a w:fldSimple (CT_SimpleField,
// ECMA-376 Part 1 §17.16.19) or a sequence of w:fldChar (CT_FldChar,
// §17.16.18) with w:instrText (CT_Text, §17.16.23).
test('the first field does not hide a later field, including between disjoint selections', async () => {
  const simple = p(
    run('AB') + '<w:fldSimple w:instr=" SEQ Figure ">' + run('OLD-FIRST') + '</w:fldSimple>'
  );
  const complex = p(run('CD') + field('SEQ Figure', 'OLD-SECOND'));
  const editor = mount(pack(FILLER + simple + FILLER + complex + FILLER));
  try {
    const surface = editor.surface!;
    const ids = surface.session.paragraphIds();
    const read = (a: number, b: number, offset = 1) => {
      surface.setSelection({
        anchor: { paragraphId: ids[a]!, offset: 0 },
        head: { paragraphId: ids[b]!, offset },
      });
      return surface.fieldUpdateState().atSelection;
    };
    expect(read(0, 3)).toBe(false);
    expect(read(5, 8)).toBe(false);
    expect(read(10, 13)).toBe(false);
    expect(read(0, 4, 1)).toBe(false);
    expect(read(0, 4, 2)).toBe(true);
    expect(read(0, 13)).toBe(true);
    expect(read(5, 9, 1)).toBe(false);
    expect(read(5, 9, 2)).toBe(true);
    expect(read(13, 5)).toBe(true);
    expect(read(0, 13)).toBe(true);
    expect(editor.exec({ type: 'updateFields', scope: 'selection' }).ok).toBe(true);
    const xml = await xmlOf(editor);
    expect(xml).not.toContain('OLD-FIRST');
    expect(xml).not.toContain('OLD-SECOND');
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(await xmlOf(editor)).toContain('OLD-SECOND');
    expect(read(5, 13)).toBe(true);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(read(0, 4, 2)).toBe(true);
  } finally {
    editor.destroy();
  }
});

test('removing the only field cannot hide the field after Undo', () => {
  const editor = mount(
    pack(FILLER + p(run('AB') + field('SEQ Figure', 'Old') + run('CD')) + FILLER)
  );
  try {
    const surface = editor.surface!;
    const ids = surface.session.paragraphIds();
    const read = () => {
      surface.setSelection({
        anchor: { paragraphId: ids[0]!, offset: 0 },
        head: { paragraphId: ids[8]!, offset: 1 },
      });
      return surface.fieldUpdateState().atSelection;
    };
    expect(read()).toBe(true);
    surface.setSelection({
      anchor: { paragraphId: ids[4]!, offset: 2 },
      head: { paragraphId: ids[4]!, offset: 3 },
    });
    expect(editor.exec({ type: 'insertText', text: 'plain' }).ok).toBe(true);
    expect(read()).toBe(false);
    expect(editor.can({ type: 'updateFields', scope: 'selection' })).toMatchObject({
      ok: false,
      code: 'notFound',
    });
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(read()).toBe(true);
    expect(editor.exec({ type: 'redo' }).ok).toBe(true);
    expect(read()).toBe(false);
  } finally {
    editor.destroy();
  }
});
