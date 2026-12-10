import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

// Keys that move between content controls and work their widgets (`w:sdt`, ECMA-376 Part 1,
// §17.5.2.29 to §17.5.2.32: block, row, inline, and cell level). Tab in a control that is not
// rich text goes to the next control in document order and selects its content, and Shift+Tab
// goes to the previous one. Space toggles a check box (`w14:checkbox`). Alt+ArrowDown opens the
// list of a drop-down (§17.5.2.15).

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { createDocxEditor } from '../docx-editor.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { serializeOoxmlPart } from '../../store/package/ooxml-serialize.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (tag: string, properties: string, text: string) =>
  `<w:sdt><w:sdtPr><w:tag w:val="${tag}"/>${properties}</w:sdtPr>` +
  `<w:sdtContent>${run(text)}</w:sdtContent></w:sdt>`;
const paragraph = (label: string, inner: string) => `<w:p>${run(`${label}: `)}${inner}</w:p>`;

const CHECKBOX =
  '<w14:checkbox><w14:checked w14:val="0"/>' +
  '<w14:checkedState w14:val="2612" w14:font="MS Gothic"/>' +
  '<w14:uncheckedState w14:val="2610" w14:font="MS Gothic"/></w14:checkbox>';
const DROPDOWN =
  '<w:dropDownList><w:listItem w:displayText="Small" w:value="S"/>' +
  '<w:listItem w:displayText="Large" w:value="L"/></w:dropDownList>';

/** A: plain text, B: rich text, C: check box, D: drop-down, then a body paragraph. */
const BODY =
  paragraph('A', control('A', '<w:text/>', 'Ann')) +
  paragraph('B', control('B', '<w:richText/>', 'Bold')) +
  paragraph('C', control('C', CHECKBOX, '☐')) +
  paragraph('D', control('D', DROPDOWN, 'Small')) +
  `<w:p>${run('Last line')}</w:p>`;

function docx(): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:w14="${W14}"><w:body>${BODY}<w:sectPr/></w:body></w:document>`
    ),
  });
}

const opened: (() => void)[] = [];
afterEach(() => {
  for (const close of opened.splice(0)) close();
});

function mount() {
  const container = document.createElement('div');
  document.body.append(container);
  const editor = createDocxEditor({ container, fonts: [] });
  editor.load(docx());
  opened.push(() => {
    editor.destroy();
    container.remove();
  });
  return { editor, container, surface: editor.surface! };
}

type Surface = ReturnType<typeof mount>['surface'];

function caretIn(surface: Surface, line: number, offset: number): void {
  const point = { paragraphId: surface.session.paragraphIds()[line]!, offset };
  surface.setSelection({ anchor: point, head: point });
}

function press(container: HTMLElement, key: string, init: KeyboardEventInit = {}): boolean {
  const pages = container.querySelector('.docx-pages')!;
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
  pages.dispatchEvent(event);
  return event.defaultPrevented;
}

/** The selection as [line, from, to]. */
function selected(surface: Surface): [number, number, number] {
  const { anchor, head } = surface.state().selection;
  const line = surface.session.paragraphIds().indexOf(head.paragraphId);
  return [line, Math.min(anchor.offset, head.offset), Math.max(anchor.offset, head.offset)];
}

describe('Tab between content controls', () => {
  test('Tab in a plain text control selects the content of the next control', () => {
    const { container, surface } = mount();
    caretIn(surface, 0, 4);
    expect(press(container, 'Tab')).toBe(true);
    // A rich text control gets the caret at its start, not a selection.
    expect(selected(surface)).toEqual([1, 3, 3]);
    expect(surface.session.bodyText().split('\n')[0]).toBe('A: Ann');
  });

  test('Tab in a check box goes to the drop-down, and wraps from the last control', () => {
    const { container, surface } = mount();
    caretIn(surface, 2, 3);
    press(container, 'Tab');
    expect(selected(surface)).toEqual([3, 3, 8]);
    press(container, 'Tab');
    expect(selected(surface)).toEqual([0, 3, 6]);
  });

  test('Shift+Tab goes to the previous control, and wraps from the first', () => {
    const { container, surface } = mount();
    caretIn(surface, 3, 5);
    press(container, 'Tab', { shiftKey: true });
    expect(selected(surface)).toEqual([2, 3, 4]);
    caretIn(surface, 0, 4);
    press(container, 'Tab', { shiftKey: true });
    expect(selected(surface)).toEqual([3, 3, 8]);
  });

  test('Tab in a rich text control is not a move: it types a tab', () => {
    const { container, surface } = mount();
    caretIn(surface, 1, 5);
    press(container, 'Tab');
    expect(selected(surface)[0]).toBe(1);
    expect(surface.session.bodyText().split('\n')[1]).toBe('B: Bo\tld');
  });

  test('Tab outside any control keeps its ordinary meaning', () => {
    const { container, surface } = mount();
    caretIn(surface, 4, 4);
    press(container, 'Tab');
    expect(selected(surface)[0]).toBe(4);
  });
});

describe('widget keys', () => {
  test('Space toggles the check box at the caret, and undo toggles it back', () => {
    const { container, surface } = mount();
    caretIn(surface, 2, 4);
    expect(press(container, ' ')).toBe(true);
    expect(serializeOoxmlPart(surface.session.part())).toContain('<w14:checked w14:val="1"/>');
    surface.undo();
    expect(serializeOoxmlPart(surface.session.part())).toContain('<w14:checked w14:val="0"/>');
  });

  test('Space in a plain text control types a space', () => {
    const { container, surface } = mount();
    caretIn(surface, 0, 6);
    expect(press(container, ' ')).toBe(false);
  });

  test('Alt+ArrowDown opens the drop-down list', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const requests: string[] = [];
    const result = mountPaginatedSurface(container, docx(), {
      scale: 1,
      onRequestContentControlWidget: (request) => {
        requests.push(request.kind);
        return false;
      },
    });
    if (!result.ok) throw new Error(result.reason);
    opened.push(() => {
      result.surface.destroy();
      container.remove();
    });
    caretIn(result.surface, 3, 5);
    expect(press(container, 'ArrowDown', { altKey: true })).toBe(true);
    expect(requests).toEqual(['dropdown']);
    expect(container.querySelectorAll('.docx-content-control-menu [role=option]').length).toBe(2);
  });

  test('Alt+ArrowDown outside a list control is not taken', () => {
    const { container, surface } = mount();
    caretIn(surface, 0, 4);
    expect(document.querySelectorAll('.docx-content-control-menu [role=option]').length).toBe(0);
    press(container, 'ArrowDown', { altKey: true });
    expect(document.querySelectorAll('.docx-content-control-menu [role=option]').length).toBe(0);
  });
});

describe('typing in a drop-down list', () => {
  function typeKey(container: HTMLElement, data: string): void {
    const pages = container.querySelector('.docx-pages')!;
    pages.dispatchEvent(
      new InputEvent('beforeinput', {
        inputType: 'insertText',
        data,
        bubbles: true,
        cancelable: true,
      })
    );
  }

  test('a letter inside the drop-down, or over its selected value, does nothing', () => {
    const { container, surface } = mount();
    caretIn(surface, 3, 5);
    typeKey(container, 'W');
    const paragraphId = surface.session.paragraphIds()[3]!;
    surface.setSelection({ anchor: { paragraphId, offset: 3 }, head: { paragraphId, offset: 8 } });
    typeKey(container, 'W');
    surface.flushPendingInput();
    expect(surface.session.bodyText().split('\n')[3]).toBe('D: Small');
  });

  test('a letter at an edge of the drop-down lands beside it', async () => {
    const { editor, surface } = mount();
    caretIn(surface, 3, 8);
    surface.type('K');
    caretIn(surface, 3, 3);
    surface.type('V');
    expect(surface.session.bodyText().split('\n')[3]).toBe('D: VSmallK');
    const xml = serializeOoxmlPart(surface.session.part());
    expect(xml).toMatch(/<w:sdtContent><w:r><w:t>Small<\/w:t><\/w:r><\/w:sdtContent>/);
    void editor;
  });

  test('a letter in a plain text control is typed', () => {
    const { container, surface } = mount();
    caretIn(surface, 0, 5);
    typeKey(container, 'W');
    surface.flushPendingInput();
    expect(surface.session.bodyText().split('\n')[0]).toBe('A: AnWn');
  });
});

describe('closing a host popup', () => {
  test('a cancel with focus in the popup field gives the caret back where it was', () => {
    const container = document.createElement('div');
    document.body.append(container);
    const popup = document.createElement('div');
    popup.dataset.docxPart = 'popup';
    const field = document.createElement('input');
    popup.append(field);
    let cancel = () => {};
    const result = mountPaginatedSurface(container, docx(), {
      scale: 1,
      onRequestContentControlWidget: (request) => {
        cancel = () => request.cancel();
        document.body.append(popup);
        field.focus();
        return true;
      },
    });
    if (!result.ok) throw new Error(result.reason);
    opened.push(() => {
      result.surface.destroy();
      popup.remove();
      container.remove();
    });
    caretIn(result.surface, 3, 5);
    container.querySelector<HTMLElement>('.docx-pages')!.focus();
    press(container, 'ArrowDown', { altKey: true });
    expect(document.activeElement).toBe(field);
    cancel();
    expect(document.activeElement).toBe(container.querySelector('.docx-pages'));
    expect(selected(result.surface)).toEqual([3, 5, 5]);
    const native = document.getSelection()!;
    expect(container.querySelector('.docx-pages')!.contains(native.anchorNode)).toBe(true);
  });
});
