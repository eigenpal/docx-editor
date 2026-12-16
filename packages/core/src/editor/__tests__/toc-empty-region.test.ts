// A table of contents with no cached entries (TOC field, ECMA-376 Part 1, 17.16.5.68): the
// begin, separate, and end `w:fldChar` (17.16.18) share one paragraph with nothing between
// them, often in a block `w:sdt` (17.5.2.29) whose `w:docPartObj` (17.5.2.13) names the
// "Table of Contents" gallery (`w:docPartGallery`, 17.5.2.11).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { paragraphTextOf } from '@docx-editor.dev/core/store';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { reviewModule } from '../../../../pro/src/review/review-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function docx(body: string, settings = ''): Uint8Array {
  return zipSync({
    ...(settings
      ? { 'word/settings.xml': strToU8(`<w:settings xmlns:w="${W}">${settings}</w:settings>`) }
      : {}),
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
        '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
        '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/_rels/document.xml.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${settings ? '<Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>' : ''}</Relationships>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}">` +
        '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="TOCHeading"><w:name w:val="TOC Heading"/></w:style>' +
        '</w:styles>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string, style = '') =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
/** The field with nothing between its separator and its end, as converters write it. */
const EMPTY_FIELD =
  '<w:p><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve">TOC \\o "1-1" \\h \\z \\u</w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
const GALLERY_TOC =
  '<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>' +
  '<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>' +
  p('Contents', 'TOCHeading') +
  EMPTY_FIELD +
  '</w:sdtContent></w:sdt>';
const BODY = p('Before') + GALLERY_TOC + p('Introduction', 'Heading1') + p('After');

const mounted: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of mounted.splice(0)) {
    editor.destroy();
    container.remove();
  }
});

function mount(
  body = BODY,
  options: { review?: boolean; translate?: (key: string) => string; settings?: string } = {}
) {
  const container = document.createElement('div');
  document.body.append(container);
  const { review, settings, ...rest } = options;
  const editor = createDocxEditor({
    container,
    document: docx(body, settings),
    ...(review ? { author: 'Reviewer', modules: [reviewModule()] } : {}),
    ...rest,
  });
  mounted.push({ editor, container });
  const surface = editor.surface!;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  const paragraph = (text: string) =>
    surface.session
      .paragraphIds()
      .find((id) => paragraphTextOf(surface.session.part(), id) === text);
  const chrome = () =>
    pages.querySelector<HTMLElement>('.docx-content-control-chrome[data-docx-toc]');
  const placeholder = () => pages.querySelector<HTMLElement>('[data-docx-toc-empty]');
  const fragmentOf = (text: string) =>
    pages.querySelector<HTMLElement>(
      `.docx-paragraph-fragment[data-paragraph-id="${paragraph(text)}"]`
    )!;
  const caretIn = (text: string) => {
    const id = paragraph(text)!;
    surface.setSelection({
      anchor: { paragraphId: id, offset: 1 },
      head: { paragraphId: id, offset: 1 },
    });
  };
  return { editor, surface, pages, paragraph, chrome, placeholder, fragmentOf, caretIn };
}

function hover(target: Element): void {
  target.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: 1, clientY: 1 }));
}

function press(target: Element): void {
  const init = { bubbles: true, cancelable: true, button: 0, clientX: 1, clientY: 1 };
  target.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerId: 1 }));
  target.dispatchEvent(new MouseEvent('mousedown', init));
  target.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerId: 1 }));
  target.dispatchEvent(new MouseEvent('mouseup', init));
  target.dispatchEvent(new MouseEvent('click', init));
}

test('an empty table of contents paints the label tab, shown on hover, with Refresh', () => {
  const { editor, paragraph, chrome, placeholder } = mount();
  expect(placeholder()).not.toBeNull();
  // The tab exists before any entry does, and names the region as empty.
  expect(chrome()).not.toBeNull();
  expect(chrome()!.hasAttribute('data-toc-empty')).toBe(true);
  const refresh = chrome()!.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!;
  expect(refresh).not.toBeNull();
  expect(chrome()!.hasAttribute('data-hover')).toBe(false);

  hover(placeholder()!);
  expect(chrome()!.hasAttribute('data-hover')).toBe(true);
  // The pointer on the way to the button is over the tab, which is still the region.
  hover(refresh);
  expect(chrome()!.hasAttribute('data-hover')).toBe(true);

  press(refresh);
  chrome()!
    .closest('.docx-pages')!
    .parentElement!.querySelector<HTMLButtonElement>('[data-toc-update=entire]')!
    .click();
  expect(placeholder()).toBeNull();
  const rows = editor.surface!.session.paragraphIds().filter((id) => {
    const text = paragraphTextOf(editor.surface!.session.part(), id);
    return text.startsWith('Introduction') && text !== 'Introduction';
  });
  expect(rows).toHaveLength(1);
  expect(paragraph('Contents')).toBeDefined();
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(placeholder()).not.toBeNull();
});

test('a bare empty field gets the same tab, shown on hover', () => {
  const { chrome, placeholder, fragmentOf } = mount(
    p('Before') + EMPTY_FIELD + p('Introduction', 'Heading1')
  );
  expect(chrome()?.hasAttribute('data-toc-empty')).toBe(true);
  hover(placeholder()!);
  expect(chrome()!.hasAttribute('data-hover')).toBe(true);
  hover(fragmentOf('Before'));
  expect(chrome()!.hasAttribute('data-hover')).toBe(false);
});

test('the band above the region keeps the hover on a slanted way to Refresh', () => {
  const { chrome, placeholder, fragmentOf } = mount(
    p('Before') + EMPTY_FIELD + p('Introduction', 'Heading1')
  );
  hover(placeholder()!);
  const rect = (left: number, top: number, right: number, bottom: number) =>
    ({
      left,
      top,
      right,
      bottom,
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    }) as DOMRect;
  chrome()!.querySelector<HTMLElement>('.docx-toc-tab')!.getBoundingClientRect = () =>
    rect(100, 84, 250, 100);
  chrome()!.querySelector<HTMLElement>('.docx-content-control-boundary')!.getBoundingClientRect =
    () => rect(100, 100, 700, 130);
  const at = (clientX: number, clientY: number) =>
    fragmentOf('Before').dispatchEvent(
      new PointerEvent('pointermove', { bubbles: true, clientX, clientY })
    );
  // Above the region and right of the tab: the pointer is on its way to the button.
  at(500, 92);
  expect(chrome()!.hasAttribute('data-hover')).toBe(true);
  // Above the band, the pointer has left.
  at(500, 60);
  expect(chrome()!.hasAttribute('data-hover')).toBe(false);
});

test('a caret in the heading of the gallery control shows the tab of an empty table', () => {
  const { chrome, caretIn } = mount();
  caretIn('Contents');
  expect(chrome()!.hasAttribute('data-active')).toBe(true);
  caretIn('Before');
  expect(chrome()!.hasAttribute('data-active')).toBe(false);
});

test('while suggesting, the hover tab button carries the refusal of the refresh command', () => {
  const { editor, chrome, placeholder } = mount(BODY, { review: true });
  expect(editor.setEditingMode('suggesting').ok).toBe(true);
  hover(placeholder()!);
  const refusal = editor.can({ type: 'refreshToc' });
  expect(refusal.ok).toBe(false);
  const button = chrome()!.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!;
  expect(button.disabled).toBe(true);
  expect(button.title).toBe(refusal.ok ? '' : refusal.reason);
  press(button);
  expect(placeholder()).not.toBeNull();
});

test('in viewing mode the tab has no button and the hint does not offer a refresh', () => {
  const { editor, pages, chrome, placeholder } = mount();
  expect(editor.exec({ type: 'setEditingMode', mode: 'viewing' }).ok).toBe(true);
  hover(placeholder()!);
  expect(chrome()!.querySelector('.docx-toc-tab__name')).not.toBeNull();
  expect(chrome()!.querySelector('.docx-toc-tab__refresh')).toBeNull();
  expect(pages.getAttribute('aria-readonly')).toBe('true');
});

test('the hint is one translated sentence, never document text', async () => {
  const words: Record<string, string> = { 'toc.emptyHint': 'Spis treści jest pusty.' };
  const { editor, pages, placeholder } = mount(BODY, { translate: (key) => words[key] ?? key });
  expect(pages.style.getPropertyValue('--docx-toc-empty-hint')).toBe('"Spis treści jest pusty."');
  // Sized from the painted line, so it fits the line that layout keeps.
  expect(placeholder()!.style.getPropertyValue('--docx-toc-empty-size')).toMatch(/px$/);
  expect(placeholder()!.textContent?.trim()).toBe('');
  const xml = strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/document.xml']!);
  expect(xml).not.toContain('Spis');
  // The stylesheet carries no text of its own: with no string set, the box stays empty.
  const css = await Bun.file(new URL('../../styles/editor.css', import.meta.url)).text();
  expect(css).toContain('content: var(--docx-toc-empty-hint, none);');
});

test('without a translate, the hint is the bundled English sentence', () => {
  const { pages } = mount(BODY);
  expect(pages.style.getPropertyValue('--docx-toc-empty-hint')).toBe(
    '"Table of contents is empty."'
  );
});

/** The entry rows of the table of contents: paragraphs that name the heading but are not it. */
function entryRows(surface: DocxEditorInstance['surface']): readonly string[] {
  return surface!.session.paragraphIds().filter((id) => {
    const text = paragraphTextOf(surface!.session.part(), id);
    return text.startsWith('Introduction') && text !== 'Introduction';
  });
}

describe('field update request from a table of contents', () => {
  test('w:dirty on the TOC field asks for an update; the document update builds it', () => {
    const { editor, surface, placeholder } = mount();
    // Reported, never run on open.
    expect(editor.snapshot().fieldUpdate?.requested).toBe(true);
    expect(placeholder()).not.toBeNull();
    expect(editor.can({ type: 'updateFields', scope: 'document' })).toEqual({ ok: true });

    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    expect(entryRows(surface)).toHaveLength(1);
    expect(placeholder()).toBeNull();
    expect(editor.snapshot().fieldUpdate?.requested).toBe(false);
    // One undo step takes the whole update back.
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(entryRows(surface)).toHaveLength(0);
    expect(placeholder()).not.toBeNull();
    expect(editor.snapshot().fieldUpdate?.requested).toBe(true);
  });

  test('a second document update over a current table of contents still succeeds', () => {
    const { editor, surface } = mount();
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    expect(entryRows(surface)).toHaveLength(1);
  });

  test('w:updateFields asks for an update of a document whose only field is a TOC', () => {
    const clean = BODY.replace(' w:dirty="true"', '');
    const asked = mount(clean, { settings: '<w:updateFields w:val="true"/>' });
    expect(asked.editor.snapshot().fieldUpdate?.requested).toBe(true);
    const quiet = mount(clean);
    expect(quiet.editor.snapshot().fieldUpdate?.requested).toBe(false);
    // An update on request still works without the flag.
    expect(quiet.editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    expect(entryRows(quiet.surface)).toHaveLength(1);
  });

  test('a table of contents with w:fldLock keeps its rows and refuses as locked', () => {
    const locked = BODY.replace('w:dirty="true"', 'w:dirty="true" w:fldLock="true"');
    const { editor, surface } = mount(locked);
    const refusal = editor.can({ type: 'updateFields', scope: 'document' });
    expect(refusal).toMatchObject({ ok: false, code: 'locked' });
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(false);
    expect(entryRows(surface)).toHaveLength(0);
  });

  test('two tables of contents rebuild in one document update, and one undo takes both back', () => {
    const second = EMPTY_FIELD.replace(' w:dirty="true"', '');
    const { editor, surface } = mount(BODY + p('Middle') + second);
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(true);
    expect(entryRows(surface)).toHaveLength(2);
    expect(editor.exec({ type: 'undo' }).ok).toBe(true);
    expect(entryRows(surface)).toHaveLength(0);
  });

  test('a dirty table of contents the editor cannot rebuild does not ask', () => {
    const captions = BODY.replace('TOC \\o "1-1" \\h \\z \\u', 'TOC \\c "Figure"');
    const { editor } = mount(captions);
    expect(editor.snapshot().fieldUpdate?.requested).toBe(false);
    expect(editor.can({ type: 'updateFields', scope: 'document' })).toMatchObject({
      ok: false,
      code: 'unsupported',
      reason: 'the editor cannot refresh this table of contents',
    });
    const locked = mount(BODY.replace('w:dirty="true"', 'w:dirty="true" w:fldLock="true"'));
    expect(locked.editor.snapshot().fieldUpdate?.requested).toBe(false);
  });

  test('suggesting mode refuses the document update and keeps the table empty', () => {
    const { editor, surface } = mount(BODY, { review: true });
    expect(editor.setEditingMode('suggesting').ok).toBe(true);
    expect(editor.can({ type: 'updateFields', scope: 'document' })).toMatchObject({
      ok: false,
      code: 'unsupported',
    });
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(false);
    expect(entryRows(surface)).toHaveLength(0);
  });

  test('a protected document refuses the document update', () => {
    const { editor, surface } = mount(BODY, {
      settings: '<w:documentProtection w:edit="readOnly" w:enforcement="1"/>',
    });
    expect(editor.can({ type: 'updateFields', scope: 'document' }).ok).toBe(false);
    expect(editor.exec({ type: 'updateFields', scope: 'document' }).ok).toBe(false);
    expect(entryRows(surface)).toHaveLength(0);
  });

  test('the selection scope leaves the table of contents to its own refresh', () => {
    const { editor, surface, caretIn } = mount(
      BODY + p('See') // a paragraph with no field
    );
    caretIn('See');
    expect(editor.exec({ type: 'updateFields' }).ok).toBe(false);
    expect(entryRows(surface)).toHaveLength(0);
  });
});
