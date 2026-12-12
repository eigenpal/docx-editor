// Enter, a paste with paragraph breaks, and page or section breaks inside an inline content
// control.
//
// An inline `w:sdt` (CT_SdtRun, ECMA-376 Part 1, 17.5.2.31) lives inside one paragraph. A break
// inside it would make two controls with one `w:id` (CT_SdtPr, Part 1, 17.5.2.18), so the editor
// refuses the break with a reason and leaves the document as it was, in editing and suggesting
// mode. A break at an edge of the control lands beside it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { STORE_REJECTION_REASONS } from '../command-protection.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REASON = STORE_REJECTION_REASONS['indivisible-content']!;

function docx(paragraph: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body><w:p>${paragraph}</w:p></w:body></w:document>`
    ),
  });
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (properties: string) =>
  `<w:sdt><w:sdtPr><w:id w:val="5"/>${properties}</w:sdtPr><w:sdtContent>${run('abcdefgh')}</w:sdtContent></w:sdt>`;
/** `X ` + control(`abcdefgh`) + ` tail`: the control covers offsets 2 to 10. */
const paragraph = (properties = '') => run('X ') + control(properties) + run(' tail');

const mounted: { destroy(): void }[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  mounted.splice(0).forEach((editor) => editor.destroy());
  containers.splice(0).forEach((container) => container.remove());
});

function mount(mode: 'edit' | 'suggest', properties = '') {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ container, document: docx(paragraph(properties)) });
  mounted.push(editor);
  const surface = editor.surface!;
  surface.setAuthor('Ada');
  surface.setEditingMode(mode);
  const select = (start: number, end = start) => {
    const paragraphId = surface.session.paragraphIds()[0]!;
    surface.setSelection({
      anchor: { paragraphId, offset: start },
      head: { paragraphId, offset: end },
    });
  };
  const markup = async () =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return { editor, surface, select, markup };
}

const MODES = ['edit', 'suggest'] as const;
/** A caret, a range inside the content, and a range from the control's start. */
const SELECTIONS = [
  [4, 4],
  [3, 5],
  [2, 8],
] as const;

for (const mode of MODES) {
  for (const properties of ['', '<w:text/>']) {
    const kind = properties ? 'plain text' : 'rich text';

    test(`${mode}: a paste with paragraph breaks inside a ${kind} control refuses`, async () => {
      for (const [start, end] of SELECTIONS) {
        for (const command of [
          { type: 'pasteWithoutFormatting', text: 'A\nB' },
          { type: 'paste', text: 'A\nB', html: '<p>A</p><p>B</p>' },
        ] as const) {
          // In editing mode the rich paste over a range from the control start lands before
          // the control (tested below).
          if (mode === 'edit' && command.type === 'paste' && start === 2) continue;
          const { editor, surface, select, markup } = mount(mode, properties);
          select(start, end);
          const revision = surface.session.packageRevision();
          expect(editor.exec(command)).toEqual({ ok: false, code: 'unsupported', reason: REASON });
          expect(surface.session.packageRevision()).toBe(revision);
          expect(surface.session.bodyText()).toBe('X abcdefgh tail');
          const xml = await markup();
          expect(xml.split('<w:sdt>')).toHaveLength(2);
          expect(xml.split('<w:id w:val="5"/>')).toHaveLength(2);
        }
      }
    });

    test(`${mode}: Enter inside a ${kind} control refuses with a reason`, () => {
      for (const [start, end] of mode === 'edit' ? SELECTIONS.slice(0, 2) : SELECTIONS) {
        const { surface, select } = mount(mode, properties);
        select(start, end);
        const before = surface.refusalCount();
        surface.splitParagraph();
        expect(surface.refusalSince(before)).toBe(REASON);
        expect(surface.session.bodyText()).toBe('X abcdefgh tail');
        expect(surface.layout().contentControls).toHaveLength(1);
      }
    });
  }

  test(`${mode}: page and section breaks and tables inside a control refuse`, () => {
    for (const kind of ['page', 'section'] as const) {
      const { editor, surface, select } = mount(mode);
      select(4);
      expect(editor.exec({ type: 'insertBreak', kind })).toMatchObject({
        ok: false,
        reason: REASON,
      });
      expect(surface.session.bodyText()).toBe('X abcdefgh tail');
      expect(surface.layout().contentControls).toHaveLength(1);
    }
    const { editor, surface, select } = mount(mode);
    select(4);
    expect(editor.can({ type: 'insertTable', rows: 1, cols: 1 })).toEqual({
      ok: false,
      code: 'unsupported',
      reason: REASON,
    });
    expect(editor.exec({ type: 'insertTable', rows: 1, cols: 1 })).toMatchObject({
      ok: false,
      reason: REASON,
    });
    expect(surface.layout().contentControls).toHaveLength(1);
  });

  test(`${mode}: Enter at either edge of a control splits beside it`, async () => {
    for (const offset of [2, 10]) {
      const { surface, select, markup } = mount(mode);
      select(offset);
      surface.splitParagraph();
      expect(surface.session.paragraphIds()).toHaveLength(2);
      const xml = await markup();
      expect(xml.split('<w:sdt>')).toHaveLength(2);
      expect(xml).toContain('<w:t>abcdefgh</w:t>');
    }
  });

  test(`${mode}: a one-line paste inside a control still lands in it`, async () => {
    const { editor, surface, select, markup } = mount(mode);
    select(4);
    expect(editor.exec({ type: 'pasteWithoutFormatting', text: 'Z' })).toEqual({
      ok: true,
      changed: true,
    });
    expect(surface.session.bodyText()).toBe('X abZcdefgh tail');
    expect((await markup()).split('<w:sdt>')).toHaveLength(2);
  });
}

// Plain text at a text control's leading edge joins the control, as a keystroke there does. A
// plain paste with paragraph breaks there writes its other lines before the control, and its
// last line into the control, in editing and suggesting mode, with or without text before it.
for (const mode of ['edit', 'suggest'] as const) {
  for (const [where, before, offset] of [
    ['a paragraph start', '', 0],
    ['text', 'X ', 2],
  ] as const) {
    for (const type of ['paste', 'pasteWithoutFormatting'] as const) {
      test(`${mode}: a plain ${type} with breaks at a control after ${where} keeps the control`, async () => {
        const container = document.createElement('div');
        document.body.append(container);
        containers.push(container);
        const body = (before ? run(before) : '') + control('') + run(' tail');
        const editor = createDocxEditor({ container, document: docx(body) });
        mounted.push(editor);
        const surface = editor.surface!;
        surface.setAuthor('Ada');
        surface.setEditingMode(mode);
        const paragraphId = surface.session.paragraphIds()[0]!;
        const caret = { paragraphId, offset };
        surface.setSelection({ anchor: caret, head: caret });
        const command = { type, text: 'A  <b>\nB' } as const;
        expect(editor.exec(command)).toEqual({ ok: true, changed: true });
        expect(surface.session.bodyText()).toBe(`${before}A  <b>\nBabcdefgh tail`);
        const ids = surface.session.paragraphIds();
        expect(surface.state().selection.head).toEqual({ paragraphId: ids[1], offset: 1 });
        const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
        expect(xml.split('<w:sdt>')).toHaveLength(2);
        // The last line is the first text in the control.
        expect(xml).toMatch(
          /<w:sdtContent>(<w:ins [^>]*>)?<w:r><w:t>B<\/w:t>|<w:sdtContent><w:r><w:t>Babcdefgh/
        );
        expect(xml).toContain('A  &lt;b&gt;</w:t>');
        surface.undo();
        expect(surface.session.bodyText()).toBe(`${before}abcdefgh tail`);
      });
    }
  }
}

function mountLeading(body: string) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ container, document: docx(body) });
  mounted.push(editor);
  const surface = editor.surface!;
  const paragraphId = surface.session.paragraphIds()[0]!;
  surface.setSelection({ anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset: 0 } });
  const markup = async () =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  return { editor, surface, markup };
}

test('a plain paste at a leading control keeps the armed format on every line', async () => {
  const { editor, markup } = mountLeading(control('') + run(' tail'));
  expect(editor.exec({ type: 'toggleMark', mark: 'bold' }).ok).toBe(true);
  expect(editor.exec({ type: 'paste', text: 'A\nB' })).toEqual({ ok: true, changed: true });
  const xml = await markup();
  expect(xml).toMatch(/<w:r><w:rPr><w:b\/><\/w:rPr><w:t>A<\/w:t><\/w:r>/);
  expect(xml).toMatch(/<w:sdtContent><w:r><w:rPr><w:b\/><\/w:rPr><w:t>B<\/w:t><\/w:r>/);
});

test('a plain paste at a locked control inside a text control lands beside the locked one', async () => {
  const inner = `<w:sdt><w:sdtPr><w:id w:val="6"/><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${run('L')}</w:sdtContent></w:sdt>`;
  const outer = `<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent>${inner}${run('o')}</w:sdtContent></w:sdt>`;
  const { editor, surface, markup } = mountLeading(outer + run(' tail'));
  expect(editor.exec({ type: 'paste', text: 'A\nB' })).toEqual({ ok: true, changed: true });
  expect(surface.session.bodyText()).toBe('A\nBLo tail');
  const xml = await markup();
  expect(xml.split('<w:sdt>')).toHaveLength(3);
  expect(xml).toContain('<w:t>L</w:t></w:r></w:sdtContent>');
});

test('an edit-mode Enter over a range from the control start splits before the control', async () => {
  const { surface, select, markup } = mount('edit');
  select(2, 8);
  surface.splitParagraph();
  expect(surface.session.bodyText()).toBe('X \ngh tail');
  const xml = await markup();
  expect(xml.split('<w:sdt>')).toHaveLength(2);
  expect(xml.split('<w:id w:val="5"/>')).toHaveLength(2);
});

test('an edit-mode rich paste over a range from the control start lands before the control', async () => {
  const { editor, surface, select, markup } = mount('edit');
  select(2, 8);
  const command = { type: 'paste', text: 'A\nB', html: '<p>A</p><p>B</p>' } as const;
  expect(editor.exec(command)).toEqual({ ok: true, changed: true });
  expect(surface.session.bodyText()).toBe('X A\nBgh tail');
  const xml = await markup();
  expect(xml.split('<w:sdt>')).toHaveLength(2);
  expect(xml).toContain('<w:t>gh</w:t></w:r></w:sdtContent>');
});

test('an edit-mode table of contents inside a control refuses with the same reason', () => {
  const { editor, surface, select } = mount('edit');
  select(4);
  expect(editor.can({ type: 'insertToc' })).toEqual({
    ok: false,
    code: 'unsupported',
    reason: REASON,
  });
  expect(editor.exec({ type: 'insertToc' })).toMatchObject({ ok: false, reason: REASON });
  expect(surface.layout().contentControls).toHaveLength(1);
});

/** The same paragraph in a default header, with an empty body paragraph. */
function docxWithHeader(): Uint8Array {
  const HDR = `${R}/header`;
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rIdH" Type="${HDR}" Target="header1.xml"/></Relationships>`
    ),
    'word/header1.xml': strToU8(`<w:hdr xmlns:w="${W}"><w:p>${paragraph()}</w:p></w:hdr>`),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:r="${R}"><w:body><w:p>${run('Body')}</w:p>` +
        '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr></w:body></w:document>'
    ),
  });
}

test('in a header, a break inside a control refuses and a table of contents names the body rule', () => {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const editor = createDocxEditor({ container, document: docxWithHeader() });
  mounted.push(editor);
  const surface = editor.surface!;
  expect(surface.enterHeaderFooter({ rId: 'rIdH' })).toBe(true);
  const paragraphId = surface.session.paragraphIdsIn({ kind: 'headerFooter', rId: 'rIdH' })[0]!;
  surface.setSelection({
    anchor: { paragraphId, offset: 4 },
    head: { paragraphId, offset: 4 },
  });
  const before = surface.refusalCount();
  surface.splitParagraph();
  expect(surface.refusalSince(before)).toBe(REASON);
  expect(editor.exec({ type: 'insertTable', rows: 1, cols: 1 })).toMatchObject({
    ok: false,
    reason: REASON,
  });
  // The body-only rule is the real blocker, so the control is not named.
  expect(editor.can({ type: 'insertTable', rows: 1, cols: 1 })).toMatchObject({ reason: REASON });
  expect(editor.can({ type: 'insertToc' })).toEqual({
    ok: false,
    code: 'unsupported',
    reason: 'a table of contents can only be inserted in the editable document body',
  });
  expect(surface.layout().contentControls).toHaveLength(1);
});
