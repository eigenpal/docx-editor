// The label tab of a generated table of contents (TOC field; ECMA-376 Part 1, 17.16.5.68, in a
// `w:docPartObj` content control, 17.5.2.13). Update and Customize appear while the caret
// is in the table. Update uses the same command as the context menu.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { strToU8, zipSync, strFromU8, unzipSync } from 'fflate';
import { detectBodyTocs, paragraphTextOf } from '@docx-editor.dev/core/store';
import { createFixedMeasurer } from '@docx-editor.dev/core/layout';
import { controlStartPage, tocBoundaryForLayout } from '../surface-toc-boundary.ts';
import { createDocxEditor, type DocxEditorInstance } from '../docx-editor.ts';
import { reviewModule } from '../../../../pro/src/review/review-module.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';

function docx(body: string, settings = ''): Uint8Array {
  const settingsRel = settings
    ? `<Relationship Id="rId8" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>`
    : '';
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
      `<Relationships xmlns="${REL}"><Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>${settingsRel}</Relationships>`
    ),
    'word/styles.xml': strToU8(
      `<w:styles xmlns:w="${W}">` +
        '<w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:name w:val="Normal"/></w:style>' +
        '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/></w:style>' +
        '</w:styles>'
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string, style = '') =>
  `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const TOC =
  '<w:sdt><w:sdtPr><w:alias w:val="Contents"/><w:docPartObj><w:docPartGallery w:val="Table of Contents"/>' +
  '<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>' +
  '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText> TOC \\o "1-1" \\h </w:instrText>' +
  '<w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Old entry</w:t></w:r></w:p>' +
  '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
  '</w:sdtContent></w:sdt>';
const BODY = p('Before') + TOC + p('Introduction', 'Heading1') + p('After');

const mounted: { editor: DocxEditorInstance; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { editor, container } of mounted.splice(0)) {
    editor.destroy();
    container.remove();
  }
});

function mount(
  options: {
    translate?: (key: string) => string;
    body?: string;
    settings?: string;
    review?: boolean;
  } = {}
) {
  const container = document.createElement('div');
  document.body.append(container);
  const { body = BODY, settings, review, ...rest } = options;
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
  const caretIn = (text: string, offset = 1) => {
    const id = paragraph(text)!;
    surface.setSelection({
      anchor: { paragraphId: id, offset },
      head: { paragraphId: id, offset },
    });
  };
  const chromes = () => [
    ...pages.querySelectorAll<HTMLElement>('.docx-content-control-chrome[data-docx-toc]'),
  ];
  const chrome = () => chromes()[0] ?? null;
  return { editor, surface, pages, paragraph, caretIn, chrome, chromes };
}

function press(target: Element): void {
  const init = { bubbles: true, cancelable: true, button: 0, clientX: 1, clientY: 1 };
  target.dispatchEvent(new PointerEvent('pointerdown', { ...init, pointerId: 1 }));
  target.dispatchEvent(new MouseEvent('mousedown', init));
  target.dispatchEvent(new PointerEvent('pointerup', { ...init, pointerId: 1 }));
  target.dispatchEvent(new MouseEvent('mouseup', init));
  target.dispatchEvent(new MouseEvent('click', init));
}

function updateAll(host: HTMLElement) {
  const root = host.closest('.docx-pages')!.parentElement!;
  press(host.querySelector('.docx-toc-tab__refresh')!);
  root.querySelector<HTMLButtonElement>('[data-toc-update=entire]')!.click();
}

test('paints a label tab with the region name and a Refresh widget, not the alias label', () => {
  const { chrome } = mount();
  const tab = chrome()!.querySelector('.docx-toc-tab')!;
  expect(tab).not.toBeNull();
  expect(tab.querySelector('.docx-toc-tab__name')).not.toBeNull();
  const refresh = tab.querySelector<HTMLButtonElement>('button.docx-toc-tab__refresh')!;
  expect(refresh.dataset.docxCcWidget).toBe('tocRefresh');
  expect(refresh.dataset.docxCcId).toBe(chrome()!.dataset.docxContentControl);
  expect(refresh.getAttribute('aria-haspopup')).toBe('menu');
  expect(tab.querySelector('.docx-toc-tab__customize')?.getAttribute('aria-haspopup')).toBe(
    'dialog'
  );
  expect(tab.getAttribute('aria-hidden')).toBeNull();
  // The document alias stays the group name; the tab says what the region is.
  expect(chrome()!.textContent).not.toContain('Contents');
});

test('the tab shows while the caret is in a row and hides when the caret leaves', () => {
  const { caretIn, chrome } = mount();
  caretIn('Before');
  expect(chrome()!.hasAttribute('data-active')).toBe(false);
  caretIn('Old entry');
  expect(chrome()!.hasAttribute('data-active')).toBe(true);
  caretIn('After');
  expect(chrome()!.hasAttribute('data-active')).toBe(false);
});

test('Refresh rebuilds the table, keeps the caret in its first row, and undoes in one step', () => {
  const { editor, surface, paragraph, caretIn, chrome } = mount();
  caretIn('Old entry', 2);
  updateAll(chrome()!);
  expect(paragraph('Old entry')).toBeUndefined();
  const head = surface.state().selection.head;
  const firstRow = paragraphTextOf(surface.session.part(), head.paragraphId);
  expect(firstRow.startsWith('Introduction')).toBe(true);
  expect(editor.snapshot().writeLock?.code).toBe('tableOfContents');
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(paragraph('Old entry')).toBeDefined();
  expect(surface.state().selection.head.paragraphId).toBe(paragraph('Old entry'));
});

test('the button names the whole command in its tooltip, in the interface language', () => {
  const english = mount();
  english.caretIn('Old entry', 2);
  const button = english.chrome()!.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!;
  expect(button.disabled).toBe(false);
  expect(button.getAttribute('aria-label')).toBe('Update');
  expect(button.closest('[role=group]')?.getAttribute('aria-label')).toBe('Table of contents');
  expect(button.title).toBe('Refresh table of contents');
  const polish = mount({
    translate: (key) => (key === 'toc.refresh' ? 'Odśwież spis treści' : key),
  });
  polish.caretIn('Old entry', 2);
  const translated = polish.chrome()!.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!;
  expect(translated.title).toBe('Odśwież spis treści');
});

test('the button takes the disabled state and reason of the refresh command', () => {
  const settings = '<w:documentProtection w:edit="forms" w:enforcement="1"/>';
  const { editor, paragraph, caretIn, chrome } = mount({ settings });
  caretIn('Old entry', 2);
  const refusal = editor.can({ type: 'refreshToc' });
  expect(refusal.ok).toBe(false);
  const refresh = chrome()!.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!;
  expect(refresh.disabled).toBe(true);
  expect(refresh.title).toBe(refusal.ok ? '' : refusal.reason);
  press(refresh);
  expect(paragraph('Old entry')).toBeDefined();
});

test('in suggesting mode the button is disabled with the refusal of the refresh command', () => {
  const { editor, paragraph, caretIn, chrome } = mount({ review: true });
  expect(editor.setEditingMode('suggesting').ok).toBe(true);
  caretIn('Old entry', 2);
  const refusal = editor.can({ type: 'refreshToc' });
  expect(refusal.ok).toBe(false);
  const refresh = chrome()!.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!;
  expect(refresh.disabled).toBe(true);
  expect(refresh.title).toBe(refusal.ok ? '' : refusal.reason);
  press(refresh);
  expect(paragraph('Old entry')).toBeDefined();
});

test('a table whose entries cannot be found gets a disabled button', () => {
  const caption = TOC.replace('TOC \\o "1-1" \\h', 'TOC \\c "Figure"');
  const { caretIn, chrome } = mount({ body: p('Before') + caption + p('After') });
  caretIn('Old entry', 2);
  expect(chrome()!.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!.disabled).toBe(true);
});

test('a press refreshes the table it belongs to, and leaves no target behind', () => {
  const second = TOC.replace('Old entry', 'Second old');
  const body = p('Before') + TOC + p('Middle') + second + p('Introduction', 'Heading1');
  const { editor, paragraph, caretIn, chromes } = mount({ body });
  expect(chromes()).toHaveLength(2);
  caretIn('Second old', 2);
  updateAll(chromes()[1]!);
  expect(paragraph('Second old')).toBeUndefined();
  expect(paragraph('Old entry')).toBeDefined();
  // The caret moves into the first table without a click; the next command acts there.
  caretIn('Old entry', 2);
  expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
  expect(paragraph('Old entry')).toBeUndefined();
});

test('a table of contents without a content control gets the same tab', () => {
  const bare = TOC.replace(/<w:sdt>.*?<w:sdtContent>/, '').replace('</w:sdtContent></w:sdt>', '');
  const { paragraph, caretIn, chrome } = mount({
    body: p('Before') + bare + p('Introduction', 'Heading1'),
  });
  caretIn('Old entry', 2);
  expect(chrome()!.hasAttribute('data-active')).toBe(true);
  updateAll(chrome()!);
  expect(paragraph('Old entry')).toBeUndefined();
});

test('a document nobody may write gets the name without the Refresh button', () => {
  const { editor, caretIn, chrome } = mount();
  expect(editor.exec({ type: 'setEditingMode', mode: 'viewing' }).ok).toBe(true);
  caretIn('Old entry');
  expect(chrome()!.querySelector('.docx-toc-tab__name')).not.toBeNull();
  expect(chrome()!.querySelector('.docx-toc-tab__refresh')).toBeNull();
});

test('the words come from the interface language', () => {
  const words: Record<string, string> = {
    'toc.tabLabel': 'Spis treści',
    'toc.update': 'Odśwież',
    'toc.allLevels': 'Wszystkie poziomy',
    'toc.hyphen': 'Kreski',
  };
  const { pages, chrome, caretIn } = mount({ translate: (key) => words[key] ?? key });
  const style = pages.style;
  expect(style.getPropertyValue('--docx-toc-tab-name')).toBe('"Spis treści"');
  expect(style.getPropertyValue('--docx-toc-tab-refresh')).toBe('"Odśwież"');
  caretIn('Old entry');
  press(chrome()!.querySelector('.docx-toc-tab__customize')!);
  const dialog = pages.parentElement!.querySelector('dialog')!;
  expect(dialog.querySelector('[name=level] [value=all]')!.textContent).toBe(
    words['toc.allLevels']!
  );
  expect(dialog.querySelector('[value=hyphen]')!.textContent).toBe('Kreski');
});

test('the tab uses the English catalogue when the language has no translation', () => {
  const { pages } = mount({ translate: (key) => key });
  expect(pages.style.getPropertyValue('--docx-toc-tab-refresh')).toBe('"Update"');
  expect(pages.style.getPropertyValue('--docx-toc-tab-customize')).toBe('"Customize"');
});

test('exec with the caret in the rows also moves the caret to the first row', () => {
  const { editor, surface, caretIn } = mount();
  caretIn('Old entry', 2);
  expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
  const head = surface.state().selection.head;
  expect(paragraphTextOf(surface.session.part(), head.paragraphId)).toStartWith('Introduction');
});

test('a page-number refresh keeps the caret where it is', () => {
  const body = p('Before') + TOC + p('One', 'Heading1') + p('Two', 'Heading1');
  const { editor, surface, paragraph } = mount({ body });
  expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
  const row = surface.session.paragraphIds().find((id) => {
    const text = paragraphTextOf(surface.session.part(), id);
    return text.startsWith('Two') && text !== 'Two';
  });
  expect(row).toBeDefined();
  surface.setSelection({
    anchor: { paragraphId: row!, offset: 2 },
    head: { paragraphId: row!, offset: 2 },
  });
  expect(editor.exec({ type: 'refreshToc', mode: 'pageNumbers' }).ok).toBe(true);
  expect(surface.state().selection.head).toEqual({ paragraphId: row!, offset: 2 });
  expect(paragraph('Old entry')).toBeUndefined();
});

test('a refresh of another table by id leaves the caret in this table', () => {
  const second = TOC.replace('Old entry', 'Second old');
  const body = p('Before') + TOC + p('Middle') + second + p('Introduction', 'Heading1');
  const { editor, surface, paragraph, caretIn, chromes } = mount({ body });
  caretIn('Old entry', 2);
  const before = surface.state().selection.head;
  updateAll(chromes()[1]!);
  expect(paragraph('Second old')).toBeUndefined();
  expect(surface.state().selection.head).toEqual(before);
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(paragraph('Second old')).toBeDefined();
});

test('a progressive open uses the same table id before and after the control is laid out', () => {
  const { surface } = mount({
    body: p('Before') + '<w:p><w:r><w:br w:type="page"/></w:r></w:p>' + TOC + p('After'),
  });
  const part = surface.session.part();
  const toc = detectBodyTocs(part)[0]!;
  const complete = surface.layout();
  const opening = {
    ...complete,
    contentControls: [],
    pages: complete.pages.map((page) => ({ ...page, contentControls: [] })),
  };
  const measure = createFixedMeasurer(6, 14);
  const full = tocBoundaryForLayout(toc, complete, part, measure)!;
  const early = tocBoundaryForLayout(toc, opening, part, measure)!;
  expect(full.additional).toBe(false);
  expect(early.additional).toBe(true);
  expect(early.boundary.id).toBe(full.boundary.id);
  expect(controlStartPage(opening, early.boundary.id)).toBe(1);
});

test('a long table shows its tab only on top of the region where it starts', () => {
  const rows = Array.from({ length: 80 }, (_, i) => p(`Row ${i}`)).join('');
  const long = TOC.replace('<w:p><w:r><w:fldChar w:fldCharType="end"/>', `${rows}$&`);
  const { pages, caretIn } = mount({ body: p('Before') + long + p('After') });
  caretIn('Row 70');
  const fragments = [...pages.querySelectorAll('.docx-content-control-chrome[data-docx-toc]')];
  expect(fragments.length).toBeGreaterThan(1);
  // The stylesheet hides the tab of a page the table continues to, where it would cover the
  // header. The first page keeps it.
  const [first, ...rest] = fragments;
  expect(first!.hasAttribute('data-toc-continued')).toBe(false);
  for (const fragment of fragments) expect(fragment.hasAttribute('data-active')).toBe(true);
  for (const fragment of rest) expect(fragment.hasAttribute('data-toc-continued')).toBe(true);
});

function change(dialog: HTMLElement, name: string, value: string) {
  const field = dialog.querySelector<HTMLInputElement>(`[name="${name}"]`)!;
  field.value = value;
  field.dispatchEvent(new Event('change', { bubbles: true }));
}

test('a repaint with the Update menu open keeps the caret in the selected row', () => {
  const { surface, chrome, pages, caretIn, paragraph } = mount();
  caretIn('Old entry', 4);
  const before = surface.state().selection;
  press(chrome()!.querySelector('.docx-toc-tab__refresh')!);
  // Chrome can collapse its selection at the first page when a font loads.
  // The press on Update did not start a document selection gesture.
  const line = pages.querySelector(`[data-line-id][data-paragraph-id="${paragraph('Before')}"]`)!;
  const range = document.createRange();
  range.setStart(line, 0);
  range.collapse(true);
  const selection = document.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  surface.contentControls.setShowAll(true);
  expect(surface.state().selection).toEqual(before);
  pages.parentElement!.querySelector<HTMLButtonElement>('[data-toc-update=pageNumbers]')!.click();
  expect(surface.state().selection).toEqual(before);
});

test('the update menu keeps saved entries on a numbers-only update and closes on Escape', () => {
  const { chrome, pages, caretIn, paragraph } = mount();
  caretIn('Old entry');
  const root = pages.parentElement!;
  press(chrome()!.querySelector('.docx-toc-tab__refresh')!);
  expect(root.querySelectorAll('[data-toc-update]')).toHaveLength(2);
  root.querySelector<HTMLButtonElement>('[data-toc-update=pageNumbers]')!.click();
  expect(paragraph('Old entry')).toBeDefined();
  press(chrome()!.querySelector('.docx-toc-tab__refresh')!);
  root
    .querySelector('[role=menu]')!
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  expect(root.querySelector('[data-toc-popup]')).toBeNull();
});

test('a table without page numbers omits the page action, leader and alignment settings', () => {
  const { chrome, pages, caretIn } = mount({ body: BODY.replace('\\h ', '\\h \\n ') });
  caretIn('Old entry');
  // A screen reader can activate a button with no preceding pointer gesture.
  chrome()!.querySelector<HTMLButtonElement>('.docx-toc-tab__refresh')!.click();
  const root = pages.parentElement!;
  expect(root.querySelector('[data-toc-update=entire]')).not.toBeNull();
  expect(root.querySelector('[data-toc-update=pageNumbers]')).toBeNull();
  root
    .querySelector('[role=menu]')!
    .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  chrome()!.querySelector<HTMLButtonElement>('.docx-toc-tab__customize')!.click();
  const dialog = root.querySelector('dialog')!;
  expect(dialog.querySelector('[name=indent]')).not.toBeNull();
  expect(dialog.querySelector('[name=leader], [name=alignment], [name=position]')).toBeNull();
});

test('Customize rejects an invalid draft before changing levels or writing the document', async () => {
  const { chrome, pages, caretIn, editor } = mount({ body: BODY.replace('"1-1"', '"1-2"') });
  caretIn('Old entry');
  const before = unzipSync(new Uint8Array(await editor.save()));
  press(chrome()!.querySelector('.docx-toc-tab__customize')!);
  const dialog = pages.parentElement!.querySelector<HTMLDialogElement>('dialog')!;
  change(dialog, 'after', '-4');
  change(dialog, 'level', '1');
  expect(dialog.querySelector<HTMLSelectElement>('[name=level]')!.value).toBe('all');
  change(dialog, 'after', '2');
  change(dialog, 'font', 'url(https://example.invalid/font)');
  expect(dialog.querySelector<HTMLInputElement>('[name=font]')!.validity.valid).toBe(false);
  dialog.querySelector<HTMLButtonElement>('[type=submit]')!.click();
  expect(dialog.open).toBe(true);
  const after = unzipSync(new Uint8Array(await editor.save()));
  for (const name of ['word/styles.xml', 'word/document.xml'])
    expect(after[name]).toEqual(before[name]);
});

test('Customize keeps a draft without a preview, saves several levels and undoes in one step', async () => {
  const { chrome, pages, caretIn, paragraph, editor } = mount({
    body: BODY.replace('"1-1"', '"1-2"'),
  });
  caretIn('Old entry');
  function open() {
    press(chrome()!.querySelector('.docx-toc-tab__customize')!);
    return pages.parentElement!.querySelector<HTMLDialogElement>('dialog')!;
  }
  const canceled = open();
  change(canceled, 'after', '16');
  change(canceled, 'leader', 'hyphen');
  expect(canceled.querySelector('.docx-toc-preview')).toBeNull();
  expect(paragraph('Old entry')).toBeDefined();
  canceled.querySelector<HTMLButtonElement>('button[type=button]')!.click();
  expect(paragraph('Old entry')).toBeDefined();
  const dialog = open();
  expect(dialog.querySelector<HTMLSelectElement>('[name=leader]')!.value).toBe('dot');
  expect(dialog.querySelector<HTMLSelectElement>('[name=level]')!.value).toBe('all');
  expect(dialog.querySelector<HTMLInputElement>('[name=after]')!.value).toBe('5');
  change(dialog, 'after', '0');
  change(dialog, 'line', '1.15');
  change(dialog, 'font', 'A & B');
  change(dialog, 'leader', 'hyphen');
  change(dialog, 'color', '#cc0000');
  change(dialog, 'size', '13.5');
  change(dialog, 'level', '1');
  expect(dialog.querySelector<HTMLSelectElement>('[name=leader]')!.value).toBe('hyphen');
  change(dialog, 'indent', '24');
  change(dialog, 'level', '0');
  expect(dialog.querySelector<HTMLInputElement>('[name=after]')!.value).toBe('0');
  dialog.querySelector<HTMLButtonElement>('[type=submit]')!.click();
  expect(dialog.isConnected).toBe(false);
  expect(paragraph('Old entry')).toBeUndefined();
  const xml = async () =>
    strFromU8(unzipSync(new Uint8Array(await editor.save()))['word/styles.xml']!);
  const styles = await xml();
  const updatedSelection = editor.surface!.state().selection;
  expect(styles.match(/w:leader="hyphen"/g)).toHaveLength(2);
  for (const property of [
    'w:after="0"',
    'w:line="276"',
    'w:ascii="A &amp; B"',
    'w:leader="hyphen"',
    'w:val="CC0000"',
    'w:val="27"',
    'w:left="480"',
  ])
    expect(styles).toContain(property);
  expect(editor.exec({ type: 'undo' }).ok).toBe(true);
  expect(paragraph('Old entry')).toBeDefined();
  expect(await xml()).not.toContain('w:styleId="TOC1"');
  expect(editor.exec({ type: 'redo' }).ok).toBe(true);
  expect(await xml()).toBe(styles);
  expect(editor.surface!.state().selection).toEqual(updatedSelection);
  editor.load(await editor.save());
  expect(editor.exec({ type: 'refreshToc' }).ok).toBe(true);
  expect(await xml()).toBe(styles);
  const id =
    pages.parentElement?.querySelector<HTMLElement>('.docx-generated-region')?.dataset
      .paragraphId ??
    editor
      .surface!.session.paragraphIds()
      .find((id) =>
        paragraphTextOf(editor.surface!.session.part(), id).startsWith('Introduction\t')
      )!;
  editor.surface!.setSelection({
    anchor: { paragraphId: id, offset: 1 },
    head: { paragraphId: id, offset: 1 },
  });
  expect(editor.snapshot().writeLock?.code).toBe('tableOfContents');
  expect(editor.exec({ type: 'insertText', text: 'accidental' }).ok).toBe(false);
});
