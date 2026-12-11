// A deletion that removes or empties a content control keeps each range marker whose partner
// stays outside it: a bookmark start pairs with its end by `w:id` (ECMA-376 Part 1, 17.13.2,
// 17.13.6.1, and 17.13.6.2). The emptied control still shows its prompt (`w:showingPlcHdr`).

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
      `<w:document xmlns:w="${W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const sdt = (inner: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
const START = '<w:bookmarkStart w:id="1" w:name="mark"/>';
const END = '<w:bookmarkEnd w:id="1"/>';
const BLANK = '     ';
/** "He" + control(bookmark start + "Control") + " Ta" + bookmark end + "il". */
const WHOLE = `<w:p>${run('He')}${sdt(START + run('Control'))}${run(' Ta')}${END}${run('il')}</w:p>`;
/** "ab" + control("Outer " + control(bookmark start + "Inner")) + "cd" + bookmark end. */
const NESTED = `<w:p>${run('ab')}${sdt(run('Outer ') + sdt(START + run('Inner')))}${run('cd')}${END}</w:p>`;

const surfaces: PaginatedSurface[] = [];
const containers: HTMLElement[] = [];
afterEach(() => {
  for (const surface of surfaces.splice(0)) surface.destroy();
  for (const container of containers.splice(0)) container.remove();
});

function mount(paragraph: string, editingMode?: 'suggest') {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const result = mountPaginatedSurface(
    container,
    docx(`<w:p>${run('First.')}</w:p>${paragraph}<w:p>${run('Last.')}</w:p>`),
    { scale: 1, ...(editingMode ? { editingMode, author: 'Ada' } : {}) }
  );
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  surfaces.push(result.surface);
  const surface = result.surface;
  const middle = surface.session.paragraphIds()[1]!;
  const select = (start: number, end: number) =>
    surface.setSelection({
      anchor: { paragraphId: middle, offset: start },
      head: { paragraphId: middle, offset: end },
    });
  const xml = () => serializeOoxmlPart(surface.session.part());
  const type = (data: string) => {
    container.querySelector<HTMLElement>('.docx-pages')!.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertText',
        data,
      })
    );
    surface.flushPendingInput();
  };
  const accept = () =>
    expect(surface.session.applyTreeOps([{ op: 'acceptAllRevisions' }]).committed).toBe(true);
  return { surface, select, xml, type, accept };
}

function expectOnePair(xml: string) {
  expect(xml.match(/<w:bookmarkStart /g)).toHaveLength(1);
  expect(xml.match(/<w:bookmarkEnd /g)).toHaveLength(1);
}

describe('a deletion past both ends of a control keeps its bookmark start', () => {
  test('in edit mode, and undo brings the control back', () => {
    const m = mount(WHOLE);
    const before = m.xml();
    m.select(1, 11);
    m.surface.deleteBackward();
    expect(m.surface.session.bodyText()).toBe('First.\nHail\nLast.');
    expect(m.xml()).not.toContain('<w:sdt>');
    expect(m.xml()).toMatch(/<w:t>H<\/w:t><\/w:r><w:bookmarkStart w:id="1" w:name="mark"\/>/);
    expectOnePair(m.xml());
    m.surface.undo();
    expect(m.xml()).toBe(before);
  });

  // Suggesting strikes this control's content from inside, so accept keeps the control.
  test('in suggesting mode, once the deletion is accepted, with the control prompt', () => {
    const m = mount(WHOLE, 'suggest');
    m.select(1, 11);
    m.surface.deleteBackward();
    m.accept();
    expect(m.surface.session.bodyText()).toBe(`First.\nH${BLANK}ail\nLast.`);
    expect(m.xml()).toContain(`<w:showingPlcHdr/></w:sdtPr><w:sdtContent>${START}<w:r>`);
    expectOnePair(m.xml());
  });

  test('when typing replaces the range', () => {
    const m = mount(WHOLE);
    m.select(1, 11);
    m.type('X');
    expect(m.surface.session.bodyText()).toBe('First.\nHXail\nLast.');
    expectOnePair(m.xml());
  });
});

describe('emptying a control keeps a bookmark start inside a nested control', () => {
  test('in edit mode the control shows its prompt after the bookmark start', () => {
    const m = mount(NESTED);
    m.select(2, 13);
    m.surface.deleteBackward();
    expect(m.surface.session.bodyText()).toBe(`First.\nab${BLANK}cd\nLast.`);
    expect(m.xml()).toContain(`<w:showingPlcHdr/></w:sdtPr><w:sdtContent>${START}<w:r>`);
    expectOnePair(m.xml());
  });

  test('in suggesting mode, once the deletion is accepted', () => {
    const m = mount(NESTED, 'suggest');
    m.select(2, 13);
    m.surface.deleteBackward();
    m.accept();
    expect(m.surface.session.bodyText()).toBe(`First.\nab${BLANK}cd\nLast.`);
    expect(m.xml()).toContain('<w:showingPlcHdr/>');
    expectOnePair(m.xml());
  });

  test('typing over the content keeps the bookmark start in front of the typed text', () => {
    const m = mount(NESTED);
    m.select(2, 13);
    m.type('X');
    expect(m.surface.session.bodyText()).toBe('First.\nabXcd\nLast.');
    expect(m.xml()).not.toContain('<w:showingPlcHdr/>');
    expectOnePair(m.xml());
  });
});
