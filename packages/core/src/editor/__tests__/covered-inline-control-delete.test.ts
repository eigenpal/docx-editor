// A deletion over an inline content control that the caret can type into.
//
// An inline control has a boundary at each end of its content. A range that reaches past both
// boundaries removes the control with the text around it. A range that holds all of the content
// but stays inside one boundary takes only the content: the control stays and shows its prompt
// (`w:showingPlcHdr`, ECMA-376 §17.5.2.39). A control with no type element is rich text
// (§17.5.2.26); without prompt text of its own it shows five spaces. A control locked against
// removal (`sdtLocked`, §17.5.2.23) refuses a range past both of its boundaries.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { EDITOR_ANNOUNCER_CLASS } from '../editor-announcer.ts';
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
      `<w:document xmlns:w="${W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
/** An inline control: no type element (rich text), or the given type and lock. */
const control = (text: string, extra = '') =>
  `<w:sdt><w:sdtPr><w:alias w:val="Demo"/><w:tag w:val="demo"/><w:id w:val="7"/>${extra}</w:sdtPr>` +
  `<w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;

/** The prompt of an untyped control without prompt text of its own. */
const BLANK = '     ';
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
  const announced = () =>
    container.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`)?.textContent ?? null;
  return { surface, pages, first, middle, last, select, xmlNow, controls, announced };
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
    // The range takes the whole middle paragraph; the edge paragraphs stay apart (#2400).
    expect(m.surface.session.bodyText()).toBe('First.\nLast.');
    expect(m.xmlNow()).not.toContain('<w:sdt>');
  });

  test('a range from the control content across a paragraph mark keeps the control with its prompt', () => {
    const m = mount(body());
    m.select([m.middle, START], [m.last, 2]);
    m.surface.deleteBackward();
    // A range from inside a paragraph keeps the edge paragraphs apart (#2400).
    expect(m.surface.session.bodyText()).toBe(`First.\nText before ${BLANK}\nst.`);
    expect(m.xmlNow()).toContain('<w:showingPlcHdr/>');
  });

  test('a range from before the control to the end of its content keeps it with its prompt', () => {
    const m = mount(body());
    m.select([m.middle, START - 3], [m.middle, END]);
    m.surface.deleteBackward();
    expect(m.surface.session.bodyText()).toBe(`First.\nText befo${BLANK}${AFTER}\nLast.`);
    expect(m.xmlNow()).toContain('<w:tag w:val="demo"/>');
    expect(m.xmlNow()).toContain('<w:showingPlcHdr/>');
  });

  test('a range from before a checkbox control to its end removes the control', () => {
    const box =
      '<w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="0"/>' +
      '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox></w:sdtPr>' +
      `<w:sdtContent>${run('\u2610')}</w:sdtContent></w:sdt>`;
    const m = mount(
      `<w:p>${run('First.')}</w:p><w:p>${run('ab')}${box}${run('ef')}</w:p><w:p>${run('Last.')}</w:p>`
    );
    m.select([m.middle, 1], [m.middle, 3]);
    m.surface.deleteBackward();
    expect(m.surface.session.bodyText()).toBe('First.\naef\nLast.');
    expect(m.xmlNow()).not.toContain('<w:sdt>');
  });

  const checkbox =
    '<w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="0"/>' +
    '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox></w:sdtPr>' +
    `<w:sdtContent>${run('\u2610')}</w:sdtContent></w:sdt>`;

  test('a range of exactly a checkbox glyph removes the control', () => {
    const m = mount(
      `<w:p>${run('First.')}</w:p><w:p>${run('ab')}${checkbox}${run('ef')}</w:p><w:p>${run('Last.')}</w:p>`
    );
    m.select([m.middle, 2], [m.middle, 3]);
    m.surface.deleteBackward();
    expect(m.surface.session.bodyText()).toBe('First.\nabef\nLast.');
    expect(m.xmlNow()).not.toContain('<w:sdt>');
  });

  for (const [order, inner] of [
    ['before', `${checkbox}${run('x')}`],
    ['after', `${run('x')}${checkbox}`],
  ] as const) {
    test(`exactly the content of a control with a checkbox ${order} its text shows its prompt`, () => {
      const m = mount(
        `<w:p>${run('First.')}</w:p>` +
          `<w:p>${run('ab')}<w:sdt><w:sdtPr><w:tag w:val="outer"/></w:sdtPr>` +
          `<w:sdtContent>${inner}</w:sdtContent></w:sdt>${run('ef')}</w:p>` +
          `<w:p>${run('Last.')}</w:p>`
      );
      m.select([m.middle, 2], [m.middle, 4]);
      m.surface.deleteBackward();
      expect(m.surface.session.bodyText()).toBe(`First.\nab${BLANK}ef\nLast.`);
      const xml = m.xmlNow();
      expect(xml).toContain('<w:tag w:val="outer"/>');
      expect(xml).toContain('<w:showingPlcHdr/>');
      expect(xml).not.toContain('w14:checkbox');
    });
  }

  test('a range over the content of two adjacent controls keeps both with their prompts', () => {
    const two =
      `<w:p>${run('First.')}</w:p>` +
      `<w:p>${run('ab')}${control('C')}${control('D')}${run('ef')}</w:p>` +
      `<w:p>${run('Last.')}</w:p>`;
    const m = mount(two);
    m.select([m.middle, 2], [m.middle, 4]);
    m.surface.deleteBackward();
    expect(m.surface.session.bodyText()).toBe(`First.\nab${BLANK}${BLANK}ef\nLast.`);
    expect(m.xmlNow().split('<w:showingPlcHdr/>')).toHaveLength(3);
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

  test('a range past both boundaries of a control that holds an sdtLocked control is refused', () => {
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
    const before = m.xmlNow();
    m.surface.deleteBackward();
    expect(m.surface.state().lastRejection ?? null).not.toBeNull();
    expect(m.xmlNow()).toBe(before);
  });

  test('a range past both boundaries of an sdtLocked control is refused', () => {
    const m = mount(body('<w:lock w:val="sdtLocked"/>'));
    m.select([m.middle, START - 1], [m.middle, END + 1]);
    const before = m.xmlNow();
    m.surface.deleteBackward();
    expect(m.surface.state().lastRejection ?? null).not.toBeNull();
    expect(m.xmlNow()).toBe(before);
  });

  test('a range that holds a contentLocked control and stops at its boundary removes it', () => {
    // The content cannot be emptied, and the control can be deleted only entirely (`ST_Lock`,
    // §17.18.49), so a deletion that holds all of it takes the control (#2344).
    const m = mount(body('<w:lock w:val="contentLocked"/>'));
    m.select([m.middle, START - 3], [m.middle, END]);
    m.surface.deleteBackward();
    expect(m.surface.state().lastRejection ?? null).toBeNull();
    expect(m.xmlNow()).not.toContain('<w:sdt>');
    expect(m.surface.session.bodyText()).toBe(`First.\nText befo${AFTER}\nLast.`);
  });

  test('a range that holds part of a contentLocked control refuses', () => {
    const m = mount(body('<w:lock w:val="contentLocked"/>'));
    const before = m.xmlNow();
    m.select([m.middle, START - 3], [m.middle, END - 1]);
    m.surface.deleteBackward();
    expect(m.xmlNow()).toBe(before);
  });

  test('a range past both boundaries of a contentLocked control removes it', () => {
    const m = mount(body('<w:lock w:val="contentLocked"/>'));
    m.select([m.middle, START - 3], [m.middle, END + 3]);
    m.surface.deleteBackward();
    expect(m.xmlNow()).not.toContain('<w:sdt>');
  });

  test('a range inside one boundary of an sdtLocked control empties it, and it shows its prompt', () => {
    const m = mount(body('<w:lock w:val="sdtLocked"/>'));
    m.select([m.middle, START - 1], [m.middle, END]);
    m.surface.deleteBackward();
    expect(m.surface.state().lastRejection ?? null).toBeNull();
    expect(m.xmlNow()).toContain('<w:showingPlcHdr/>');
    expect(m.surface.session.bodyText()).toBe(`First.\nText before${BLANK}${AFTER}\nLast.`);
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

// A reviewer struck a whole locked control: the control is all of a `w:del` (CT_RunTrackChange,
// ECMA-376 Part 1, 17.13.5.14). A selection of its struck text removes the control. The `w:del`
// then marks no content, so it goes too. It must not stay as a deletion with no text.
describe('a selection of a struck locked control', () => {
  test('removes the control and the emptied tracked deletion around it', () => {
    const struck =
      '<w:del w:id="6" w:author="Bo" w:date="2026-01-01T00:00:00Z">' +
      '<w:sdt><w:sdtPr><w:tag w:val="cite"/><w:lock w:val="contentLocked"/></w:sdtPr>' +
      '<w:sdtContent><w:r><w:delText>[4]</w:delText></w:r></w:sdtContent></w:sdt></w:del>';
    const m = mount(
      `<w:p>${run('First.')}</w:p><w:p>${run(BEFORE)}${struck}${run(AFTER)}</w:p>` +
        `<w:p>${run('Last.')}</w:p>`
    );
    m.select([m.middle, START], [m.middle, START + '[4]'.length]);
    m.surface.deleteForward();
    const xml = m.xmlNow();
    expect(xml).not.toContain('<w:sdt>');
    expect(xml).not.toContain('<w:del');
    expect(xml).toContain(BEFORE.trim());
    expect(xml).toContain(AFTER.trim());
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

  test('a range across paragraphs that holds a control filling a paragraph proposes it whole', () => {
    const m = mount(
      `<w:p>${run('First.')}</w:p><w:p>${control('whole middle')}</w:p><w:p>${run('Last.')}</w:p>`,
      suggesting
    );
    m.select([m.first, 'First.'.length], [m.last, 0]);
    m.surface.deleteBackward();
    expect(m.surface.state().lastRejection ?? null).toBeNull();
    expect(m.xmlNow()).toMatch(STRUCK_WHOLE);
  });

  test('a range inside one boundary proposes only the content', () => {
    const m = mount(body(), suggesting);
    m.select([m.middle, START - 1], [m.middle, END]);
    m.surface.deleteBackward();
    const xml = m.xmlNow();
    expect(xml).toContain('<w:sdtContent><w:del ');
    expect(xml).not.toMatch(STRUCK_WHOLE);
  });

  test('a range of exactly the content proposes only the text', () => {
    const m = mount(body(), suggesting);
    m.select([m.middle, START], [m.middle, END]);
    m.surface.deleteBackward();
    const xml = m.xmlNow();
    expect(xml).toContain('<w:sdtContent><w:del ');
    expect(xml).not.toMatch(STRUCK_WHOLE);
  });

  test('a covering range over a control that holds a bookmark start proposes only the content', () => {
    // A whole strike would take the start and leave the end (`w:bookmarkStart`, §17.13.6.2).
    const marked =
      `<w:p>${run('First.')}</w:p>` +
      `<w:p>${run('He')}<w:sdt><w:sdtPr/><w:sdtContent><w:bookmarkStart w:id="1" w:name="m"/>` +
      `${run('Control')}</w:sdtContent></w:sdt>${run(' Ta')}<w:bookmarkEnd w:id="1"/>${run('il')}</w:p>` +
      `<w:p>${run('Last.')}</w:p>`;
    const m = mount(marked, suggesting);
    m.select([m.middle, 1], [m.middle, 11]);
    m.surface.deleteBackward();
    const xml = m.xmlNow();
    expect(m.surface.state().lastRejection ?? null).toBeNull();
    expect(xml).not.toMatch(STRUCK_WHOLE);
    expect(xml).toMatch(/<w:sdtContent><w:bookmarkStart [^>]*\/><w:del /);
  });

  test('a covering range over a contentLocked control that holds a bookmark start is refused', () => {
    // The lock protects the content, so no strike from inside can keep the start.
    const m = mount(
      `<w:p>${run('First.')}</w:p>` +
        `<w:p>${run('He')}<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>` +
        `<w:bookmarkStart w:id="1" w:name="m"/>${run('Control')}</w:sdtContent></w:sdt>` +
        `${run(' Ta')}<w:bookmarkEnd w:id="1"/>${run('il')}</w:p>` +
        `<w:p>${run('Last.')}</w:p>`,
      suggesting
    );
    m.select([m.middle, 1], [m.middle, 11]);
    const before = m.xmlNow();
    m.surface.deleteBackward();
    expect(m.surface.state().lastRejection).toBe(
      'a suggested deletion cannot remove a content control that holds one end of a bookmark or other range'
    );
    expect(m.xmlNow()).toBe(before);
  });

  test('a covering range over a control that holds an sdtLocked control is refused', async () => {
    const inner =
      '<w:sdt><w:sdtPr><w:tag w:val="inner"/><w:lock w:val="sdtLocked"/></w:sdtPr>' +
      `<w:sdtContent>${run('IN')}</w:sdtContent></w:sdt>`;
    const m = mount(
      `<w:p>${run('First.')}</w:p>` +
        `<w:p>${run('ab')}<w:sdt><w:sdtPr><w:tag w:val="outer"/></w:sdtPr>` +
        `<w:sdtContent>${run('x')}${inner}${run('y')}</w:sdtContent></w:sdt>${run('ef')}</w:p>` +
        `<w:p>${run('Last.')}</w:p>`,
      suggesting
    );
    m.select([m.middle, 1], [m.middle, 7]);
    const before = m.xmlNow();
    m.pages.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true, cancelable: true })
    );
    // The same refusal as an untracked deletion of the range, with the same notice.
    expect(m.surface.state().lastRejection ?? null).not.toBeNull();
    expect(m.xmlNow()).toBe(before);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(m.announced()).toBe('This content is locked');
  });
});

describe('a deletion that a lock refuses', () => {
  const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const press = (pages: HTMLElement, key: string) =>
    pages.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

  test('Backspace over an sdtLocked control says that the content is locked', async () => {
    const m = mount(body('<w:lock w:val="sdtLocked"/>'));
    m.select([m.middle, START - 1], [m.middle, END + 1]);
    press(m.pages, 'Backspace');
    await wait(100);
    expect(m.announced()).toBe('This content is locked');
  });

  test('Delete in an sdtContentLocked control says that the content is locked', async () => {
    const m = mount(body('<w:lock w:val="sdtContentLocked"/>'));
    m.select([m.middle, START + 1], [m.middle, START + 2]);
    press(m.pages, 'Delete');
    await wait(100);
    expect(m.announced()).toBe('This content is locked');
  });

  test('a deletion that succeeds says nothing', async () => {
    const m = mount(body());
    m.select([m.middle, START + 1], [m.middle, START + 2]);
    press(m.pages, 'Backspace');
    await wait(100);
    expect(m.announced()).toBeNull();
  });

  test('a later deletion does not repeat an earlier refusal', async () => {
    const m = mount(body('<w:lock w:val="sdtLocked"/>'));
    m.select([m.middle, START - 1], [m.middle, END + 1]);
    m.surface.deleteBackward();
    m.select([m.first, 1], [m.first, 2]);
    press(m.pages, 'Backspace');
    await wait(100);
    expect(m.announced()).toBeNull();
  });
});
