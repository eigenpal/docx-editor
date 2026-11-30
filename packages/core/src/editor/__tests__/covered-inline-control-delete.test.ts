// A deletion over an inline content control that the caret can type into.
//
// A range that covers the whole control and more removes the control with the text around it.
// A range that holds exactly the control's content empties it, and the control then shows its
// prompt (`w:showingPlcHdr`, ECMA-376 §17.5.2.39), so the reader can still see and reach it. A
// control with no type element is rich text (§17.5.2.26), so it gets a prompt too. A control
// locked against removal (`sdtLocked`, §17.5.2.23) stays and shows its prompt.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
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
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
/** An inline control: no type element (rich text), or the given type and lock. */
const control = (text: string, extra = '') =>
  `<w:sdt><w:sdtPr><w:alias w:val="Demo"/><w:tag w:val="demo"/><w:id w:val="7"/>${extra}</w:sdtPr>` +
  `<w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;

const BEFORE = 'Text before ';
const INSIDE = 'inside';
const AFTER = ' after.';
/** The control covers [12, 18) of the middle paragraph. */
const START = BEFORE.length;
const END = START + INSIDE.length;
const body = (extra = '') =>
  `<w:p>${run('First.')}</w:p>` +
  `<w:p>${run(BEFORE)}${control(INSIDE, extra)}${run(AFTER)}</w:p>` +
  `<w:p>${run('Last.')}</w:p>`;

const surfaces: PaginatedSurface[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const surface of surfaces.splice(0)) surface.destroy();
  for (const container of containers.splice(0)) container.remove();
});

function mount(xml: string, extra: { editingMode?: 'suggest'; author?: string } = {}) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const result = mountPaginatedSurface(container, docx(xml), { scale: 1, ...extra });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  surfaces.push(result.surface);
  const surface = result.surface;
  const [first, middle, last] = surface.session.paragraphIds() as [string, string, string];
  const select = (from: [string, number], to: [string, number]) =>
    surface.setSelection({
      anchor: { paragraphId: from[0], offset: from[1] },
      head: { paragraphId: to[0], offset: to[1] },
    });
  const xmlNow = () => serializeOoxmlPart(surface.session.part());
  const controls = () => surface.layout().contentControls ?? [];
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  return { surface, pages, first, middle, last, select, xmlNow, controls };
}

describe('a range that covers a whole unlocked inline control', () => {
  test('removes the control with the text around it in one paragraph', () => {
    const m = mount(body());
    m.select([m.middle, START - 3], [m.middle, END + 3]);
    m.surface.deleteBackward();
    expect(m.surface.session.bodyText()).toBe('First.\nText befoter.\nLast.');
    expect(m.xmlNow()).not.toContain('<w:sdt>');
    expect(m.controls()).toHaveLength(0);
    expect(m.surface.state().selection.head).toEqual({ paragraphId: m.middle, offset: START - 3 });
  });

  test('removes the control when the range is the whole paragraph text', () => {
    const m = mount(body());
    m.select([m.middle, 0], [m.middle, (BEFORE + INSIDE + AFTER).length]);
    m.surface.deleteForward();
    expect(m.surface.session.bodyText()).toBe('First.\n\nLast.');
    expect(m.xmlNow()).not.toContain('<w:sdt>');
  });

  test('removes the control when the range crosses paragraphs', () => {
    const m = mount(body());
    m.select([m.first, 'First.'.length], [m.last, 0]);
    m.surface.deleteBackward();
    expect(m.surface.session.bodyText()).toBe('First.Last.');
    expect(m.xmlNow()).not.toContain('<w:sdt>');
  });

  test('removes the control when the range starts at the control and crosses a paragraph mark', () => {
    const m = mount(body());
    m.select([m.middle, START], [m.last, 2]);
    m.surface.deleteBackward();
    expect(m.surface.session.bodyText()).toBe('First.\nText before st.');
    expect(m.xmlNow()).not.toContain('<w:sdt>');
  });

  test('typing over the range replaces the control with the typed text', () => {
    const m = mount(body());
    m.select([m.middle, START - 1], [m.middle, END + 1]);
    m.pages.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data: 'X',
      })
    );
    m.surface.flushPendingInput();
    expect(m.surface.session.bodyText()).toBe('First.\nText beforeXafter.\nLast.');
    expect(m.xmlNow()).not.toContain('<w:sdt>');
  });

  test('typed controls go the same way', () => {
    const m = mount(body('<w:text/>'));
    m.select([m.middle, START - 1], [m.middle, END + 1]);
    m.surface.deleteBackward();
    expect(m.xmlNow()).not.toContain('<w:sdt>');
  });

  test('a control that holds an sdtLocked control stays, and the locked one shows its prompt', () => {
    const inner =
      '<w:sdt><w:sdtPr><w:tag w:val="inner"/><w:lock w:val="sdtLocked"/></w:sdtPr>' +
      `<w:sdtContent>${run('IN')}</w:sdtContent></w:sdt>`;
    const m = mount(
      `<w:p>${run('First.')}</w:p>` +
        `<w:p>${run('ab')}<w:sdt><w:sdtPr><w:tag w:val="outer"/></w:sdtPr>` +
        `<w:sdtContent>${run('x')}${inner}${run('y')}</w:sdtContent></w:sdt>${run('ef')}</w:p>` +
        `<w:p>${run('Last.')}</w:p>`
    );
    m.select([m.middle, 1], [m.middle, 7]);
    m.surface.deleteBackward();
    expect(m.surface.state().lastRejection ?? null).toBeNull();
    const xml = m.xmlNow();
    expect(xml).toContain('<w:tag w:val="inner"/>');
    expect(xml).toContain('<w:tag w:val="outer"/>');
    expect(xml).toContain('<w:showingPlcHdr/>');
    expect(m.surface.session.bodyText()).toBe('First.\naClick here to enter text.f\nLast.');
  });

  test('an sdtLocked control stays and shows its prompt', () => {
    const m = mount(body('<w:lock w:val="sdtLocked"/>'));
    m.select([m.middle, START - 1], [m.middle, END + 1]);
    m.surface.deleteBackward();
    expect(m.surface.state().lastRejection ?? null).toBeNull();
    const xml = m.xmlNow();
    expect(xml).toContain('<w:sdt>');
    expect(xml).toContain('<w:showingPlcHdr/>');
    expect(m.surface.session.bodyText()).toContain('Text beforeClick here to enter text.after.');
  });
});

describe('a range that holds exactly the control content', () => {
  test('keeps the control and shows its prompt', () => {
    const m = mount(body());
    m.select([m.middle, START], [m.middle, END]);
    m.surface.deleteBackward();
    const xml = m.xmlNow();
    expect(xml).toContain('<w:tag w:val="demo"/>');
    expect(xml).toContain('<w:showingPlcHdr/>');
    expect(xml).not.toContain('<w:sdtContent/>');
    const shown = m.controls();
    expect(shown).toHaveLength(1);
    expect(shown[0]!.placeholder).toBe(true);
    expect(shown[0]!.range!.end).toBeGreaterThan(shown[0]!.range!.start);
  });

  test('the shown prompt is one unit: a second press removes the control', () => {
    const m = mount(body());
    m.select([m.middle, START], [m.middle, END]);
    m.surface.deleteBackward();
    const prompt = m.controls()[0]!.range!;
    m.select([m.middle, prompt.start], [m.middle, prompt.end]);
    m.surface.deleteBackward();
    expect(m.xmlNow()).not.toContain('<w:sdt>');
    expect(m.surface.session.bodyText()).toBe(`First.\n${BEFORE}${AFTER}\nLast.`);
  });

  test('deleting the last character one press at a time shows the prompt', () => {
    const m = mount(body());
    m.select([m.middle, END], [m.middle, END]);
    for (let index = 0; index < INSIDE.length; index += 1) m.surface.deleteBackward();
    expect(m.xmlNow()).toContain('<w:showingPlcHdr/>');
    expect(m.controls()[0]!.placeholder).toBe(true);
  });
});

describe('a block control with no type element', () => {
  test('emptied by a deletion, it keeps its empty paragraph and shows no prompt', () => {
    const m = mount(
      `<w:p>${run('First.')}</w:p>` +
        '<w:sdt><w:sdtPr><w:tag w:val="block"/></w:sdtPr>' +
        `<w:sdtContent><w:p>${run('Block')}</w:p></w:sdtContent></w:sdt>` +
        `<w:p>${run('Last.')}</w:p>`
    );
    m.select([m.middle, 0], [m.middle, 'Block'.length]);
    m.surface.deleteBackward();
    expect(m.xmlNow()).toContain('<w:tag w:val="block"/>');
    expect(m.xmlNow()).not.toContain('<w:showingPlcHdr/>');
    expect(m.surface.session.bodyText()).toBe('First.\n\nLast.');
  });
});

describe('suggesting', () => {
  /** A `w:sdt` inside a `w:del`, with no `w:del` closed between them. */
  const STRUCK_WHOLE = /<w:del [^>]*>(?:(?!<\/w:del>).)*<w:sdt>/;
  const suggesting = { editingMode: 'suggest' as const, author: 'Reviewer' };

  test('a covering range proposes the control with the text around it', () => {
    const m = mount(body(), suggesting);
    m.select([m.middle, START - 1], [m.middle, END + 1]);
    m.surface.deleteBackward();
    const xml = m.xmlNow();
    expect(m.surface.state().lastRejection ?? null).toBeNull();
    // The whole control goes inside one deletion, so accepting it removes the control.
    expect(xml).toMatch(STRUCK_WHOLE);
    expect(xml).not.toContain('<w:sdtContent><w:del');
  });

  test('a range of exactly the content proposes only the text', () => {
    const m = mount(body(), suggesting);
    m.select([m.middle, START], [m.middle, END]);
    m.surface.deleteBackward();
    const xml = m.xmlNow();
    expect(xml).toContain('<w:sdtContent><w:del ');
    expect(xml).not.toMatch(STRUCK_WHOLE);
  });
});
