import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { asFormatGesture } from '../surface-format-batch.ts';
import { progressiveOpenPending } from '../surface-progressive-open.ts';
import { move, pointer, release, stubRect } from './surface-pointer-harness.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';
import { fragmentFromHtml } from '../clipboard-fragment-codec.ts';
import { readZip } from '../../store/package/zip.ts';

let surface: PaginatedSurface;
let scroller: HTMLElement;
function open(body: string | Uint8Array, progressiveOpen = false) {
  scroller = document.createElement('div');
  scroller.className = 'docx-editor__scroll-container';
  Object.defineProperty(scroller, 'clientHeight', { value: 900 });
  const container = document.createElement('div');
  scroller.append(container);
  document.body.append(scroller);
  const loaded = mountPaginatedSurface(
    container,
    typeof body === 'string' ? docx(body + '<w:sectPr/>') : body,
    {
      scale: 1,
      progressiveOpen,
    } as Parameters<typeof mountPaginatedSurface>[2]
  );
  if (!loaded.ok) throw new Error(loaded.reason);
  surface = loaded.surface;
  surface.selectAll();
  expect(progressiveOpenPending(surface)).toBe(progressiveOpen);
  return (press: () => void) => asFormatGesture(container, press);
}
function result() {
  surface.flushPendingInput();
  return serializeOoxmlPart(surface.session.part());
}
afterEach(() => {
  surface.destroy();
  scroller.remove();
});

const rtl = '<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:t>abc</w:t></w:r></w:p>';
test('physical alignment reads paragraph direction after the queued direct override is removed', () => {
  const gesture = open(rtl.repeat(4096));
  gesture(() => surface.setParagraphProperties([{ localName: 'bidi', paragraphDirection: 'ltr' }]));
  gesture(() =>
    surface.setParagraphProperties([
      { localName: 'jc', attributes: { val: 'right' }, physicalAlignment: true },
    ])
  );
  expect(surface.session.packageRevision()).toBe(0);
  const xml = result();
  expect(xml).not.toContain('<w:bidi');
  expect(xml.match(/<w:jc w:val="right"/g)).toHaveLength(4096);
  surface.undo();
  expect(result()).not.toContain('<w:jc');
});
test('opposite direction commands reach every paragraph, including unpainted pages', () => {
  const gesture = open(rtl.repeat(4096));
  for (const paragraphDirection of ['ltr', 'rtl'] as const) {
    gesture(() => surface.setParagraphProperties([{ localName: 'bidi', paragraphDirection }]));
  }
  expect(surface.session.packageRevision()).toBe(0);
  expect(result().match(/<w:bidi\b/g)).toHaveLength(4096);
});
const run = (property: string) =>
  '<w:p><w:r><w:rPr>' + property + '</w:rPr><w:t>abc</w:t></w:r></w:p>';
test('an all-bold opening page cannot turn Bold off for a mixed document', () => {
  const gesture = open(run('<w:b/>').repeat(100) + paragraph('x').repeat(3996), true);
  gesture(() => surface.toggleRunProperty('b'));
  const xml = result();
  expect(xml).not.toContain('<w:b w:val="0"');
  expect(xml.match(/<w:b\/>/g)).toHaveLength(8192);
});
test('when the whole document is bold an early toggle still turns it off', () => {
  const gesture = open(run('<w:b/>').repeat(4096), true);
  gesture(() => surface.toggleRunProperty('b'));
  expect(result().match(/<w:b w:val="0"/g)).toHaveLength(8192);
});
test('a size step during opening keeps distinct sizes on later pages', () => {
  const gesture = open(
    run('<w:sz w:val="22"/>').repeat(100) + run('<w:sz w:val="48"/>').repeat(3996),
    true
  );
  gesture(() => surface.stepFontSize('increase'));
  const xml = result();
  expect(xml).toContain('<w:sz w:val="24"');
  expect(xml).toContain('<w:sz w:val="52"');
});

test('an early press turns an existing list off across every page', () => {
  const first = open(paragraph('x').repeat(4096));
  first(() => surface.toggleList('bullet'));
  const listed = surface.save();
  surface.destroy();
  scroller.remove();
  const press = open(listed, true);
  press(() => surface.toggleList('bullet'));
  const xml = result();
  expect(xml.match(/<w:numId w:val="(?!0")/g) ?? []).toHaveLength(0);
});

function splitReplacement(last = 'DEF') {
  open(paragraph('x').repeat(4096));
  const pages = scroller.querySelector<HTMLElement>('.docx-pages')!;
  stubRect(pages, { left: 100, top: 50 });
  const press = (key: string) =>
    pages.dispatchEvent(
      new KeyboardEvent('keydown', {
        key,
        ctrlKey: key.length === 1,
        bubbles: true,
        cancelable: true,
      })
    );
  press('b');
  surface.enqueueType('ABC');
  press('Enter');
  surface.enqueueType(last);
  expect(surface.session.packageRevision()).toBe(0);
  return pages;
}

function pressSecondLine() {
  splitReplacement().dispatchEvent(pointer('pointerdown', 32, 45));
}

test('a pointer press in a queued split resolves the live paragraph when typing continues', () => {
  pressSecondLine();
  release(32, 45);
  expect(surface.session.packageRevision()).toBe(0);
  surface.enqueueType('Z');
  result();
  expect(surface.session.bodyText()).toBe('ABC\nDEFZ');
  expect(surface.state().lastRejection).toBeFalsy();
  surface.undo();
  expect(surface.session.bodyText()).toBe('ABC\nDEF');
  surface.redo();
  expect(surface.session.bodyText()).toBe('ABC\nDEFZ');
});
test('a drag keeps its anchor if a queued split finishes during the gesture', () => {
  pressSecondLine();
  surface.flushPendingInput();
  move(0, 45);
  release(0, 45);
  const last = surface.session.paragraphIds().at(-1)!;
  expect(surface.state().selection).toEqual({
    anchor: { paragraphId: last, offset: 3 },
    head: { paragraphId: last, offset: 0 },
  });
  surface.enqueueType('Z');
  result();
  expect(surface.session.bodyText()).toBe('ABC\nZ');
});

function clipboardEvent(type: 'paste' | 'copy' | 'cut', text = '', html = '') {
  const clipboardData = new DataTransfer();
  if (text) clipboardData.setData('text/plain', text);
  if (html) clipboardData.setData('text/html', html);
  const event = new ClipboardEvent(type, { bubbles: true, cancelable: true, clipboardData });
  scroller.querySelector('.docx-pages')!.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  return clipboardData;
}
function replaceBody() {
  const gesture = open(paragraph('x').repeat(4096));
  gesture(() => surface.toggleRunProperty('i'));
  surface.enqueueType('ABC');
  expect(surface.session.packageRevision()).toBe(0);
}

function copiedBody() {
  surface.selectAll();
  const fragment = fragmentFromHtml(clipboardEvent('copy').getData('text/html'));
  if (!fragment) throw new Error('Missing clipboard fragment');
  const zip = readZip(fragment.bytes);
  if (!zip.ok) throw new Error(zip.reason);
  return new TextDecoder().decode(zip.entries.get('/word/document.xml')).split('<w:body>')[1]!;
}

test('a copy of typed right-to-left text includes the same direction before publication', () => {
  const press = open(paragraph('x').repeat(4096));
  press(() => surface.toggleRunProperty('b'));
  surface.enqueueType('שלום');
  const early = copiedBody();
  expect(surface.session.packageRevision()).toBe(0);
  result();
  expect(early).toContain('<w:rtl');
  expect(early).toBe(copiedBody());
});

test('Latin letters leave a right-to-left run in the preview and the saved paragraph', () => {
  const press = open(paragraph('x').repeat(4096));
  press(() => surface.toggleRunProperty('b'));
  surface.enqueueType('שלום');
  surface.navigate('lineEnd');
  surface.enqueueType('abc');
  const early = copiedBody();
  expect(surface.session.packageRevision()).toBe(0);
  result();
  expect(early).toContain('<w:rtl');
  expect(early).toContain('abc');
  expect(early).toBe(copiedBody());
});

for (const command of ['Enter', 'Ctrl+Enter', 'Shift+Enter', 'Backspace', 'Delete']) {
  test(`the clipboard keeps the armed face after a pending ${command}`, () => {
    const press = open(paragraph('x').repeat(4096));
    press(() => surface.toggleRunProperty('b'));
    surface.enqueueType('AC');
    if (command === 'Delete') surface.navigate('left');
    press(() => surface.toggleRunProperty('i'));
    const pages = scroller.querySelector('.docx-pages')!;
    pages.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: command.split('+').at(-1)!,
        ctrlKey: command.startsWith('Ctrl+'),
        shiftKey: command.startsWith('Shift+'),
        bubbles: true,
        cancelable: true,
      })
    );
    surface.enqueueType('B');
    const early = copiedBody();
    expect(surface.session.packageRevision()).toBe(0);
    result();
    expect(early).toContain('<w:i');
    expect(early).toBe(copiedBody());
  });
}

test('typing over an italic selection keeps its formatting on the clipboard', () => {
  const press = open(paragraph('x').repeat(4096));
  press(() => surface.toggleRunProperty('b'));
  surface.enqueueType('ABC');
  surface.navigate('left');
  surface.navigate('left', true);
  press(() => surface.toggleRunProperty('i'));
  surface.enqueueType('X');
  expect(surface.formatting().italic).toBe(true);
  const early = copiedBody();
  expect(surface.session.packageRevision()).toBe(0);
  result();
  expect(surface.session.bodyText()).toBe('AXC');
  expect(early).toBe(copiedBody());
});

test('Shift+End includes the paragraph mark before extending a cut into a queued split', () => {
  splitReplacement();
  surface.navigate('documentStart');
  surface.navigate('lineEnd', true);
  expect(surface.selectedText()).toBe('ABC\n');
  surface.navigate('right', true);
  expect(surface.selectedText()).toBe('ABC\nD');
  const cut = clipboardEvent('cut');
  expect(cut.getData('text/plain')).toBe('ABC\nD');
  expect(surface.session.packageRevision()).toBe(0);
  expect(scroller.querySelector('.docx-page')!.textContent).toStartWith('EF');
  result();
  expect(surface.session.bodyText()).toBe('EF');
  clipboardEvent('paste', cut.getData('text/plain'), cut.getData('text/html'));
  result();
  expect(surface.session.bodyText()).toBe('ABC\nDEF');
  surface.undo();
  expect(surface.session.bodyText()).toBe('EF');
  surface.undo();
  expect(surface.session.bodyText()).toBe('ABC\nDEF');
  expect(surface.selectedText()).toBe('ABC\nD');
});

for (const split of [false, true]) {
  test(`cut a word from a pending replacement and preserve spacing (split ${split})`, () => {
    const text = 'alpha beta gamma';
    const prefix = split ? 'ABC\n' : '';
    if (split) splitReplacement(text);
    else {
      const press = open(paragraph('x').repeat(4096));
      press(() => surface.toggleRunProperty('b'));
      surface.enqueueType(text);
    }
    surface.navigate('lineStart');
    for (let i = 0; i < 6; i++) surface.navigate('right');
    for (let i = 0; i < 4; i++) surface.navigate('right', true);
    const cut = clipboardEvent('cut');
    expect(cut.getData('text/plain')).toBe('beta');
    expect(surface.session.packageRevision()).toBe(0);
    expect(scroller.querySelector('.docx-page')!.textContent).toContain('alpha gamma');
    result();
    expect(surface.session.bodyText()).toBe(prefix + 'alpha gamma');
    clipboardEvent('paste', cut.getData('text/plain'), cut.getData('text/html'));
    result();
    expect(surface.session.bodyText()).toBe(prefix + text);
  });
}

function selectWordAfterBold(start: number, end: number, index = 0) {
  const press = open(paragraph('alpha beta gamma').repeat(4096));
  const paragraphId = surface.session.paragraphIds()[index]!;
  press(() => surface.toggleRunProperty('b'));
  surface.setSelection({
    anchor: { paragraphId, offset: start },
    head: { paragraphId, offset: end },
  });
  expect(surface.session.packageRevision()).toBe(0);
  return press;
}

test('typing over a word selected after Bold updates the first page before publication', () => {
  selectWordAfterBold(10, 6);
  surface.enqueueType('N');
  surface.enqueueType('ew');
  expect(surface.session.packageRevision()).toBe(0);
  expect(scroller.querySelector('.docx-page')!.textContent).toContain('alpha New gamma');
  result();
  expect(surface.session.bodyText().split('\n')[0]).toBe('alpha New gamma');
  expect(surface.state().selection.head.offset).toBe(9);
  surface.undo();
  expect(surface.session.bodyText().split('\n')[0]).toBe('alpha beta gamma');
  surface.redo();
  expect(surface.session.bodyText().split('\n')[0]).toBe('alpha New gamma');
});

for (const index of [0, 2048]) {
  test(`arrows stay inside paragraph ${index} after typing during Bold`, () => {
    selectWordAfterBold(6, 10, index);
    surface.enqueueType('New');
    surface.navigate('left');
    surface.navigate('left', true);
    surface.enqueueType('o');
    expect(surface.session.packageRevision()).toBe(0);
    result();
    const line = () => surface.session.bodyText().split('\n')[index];
    expect(line()).toBe('alpha Now gamma');
    expect(surface.state().selection.head).toEqual({
      paragraphId: surface.session.paragraphIds()[index]!,
      offset: 8,
    });
    surface.undo();
    expect(line()).toBe('alpha New gamma');
    expect(surface.selectedText()).toBe('e');
  });
}

test('a later page accepts typing and deletes while Bold is still applying', () => {
  const press = selectWordAfterBold(6, 10, 2048);
  surface.enqueueType('New');
  press(() => surface.deleteBackward());
  surface.enqueueType('xt');
  expect(surface.session.packageRevision()).toBe(0);
  result();
  const lines = () => surface.session.bodyText().split('\n').slice(2047, 2050);
  expect(lines()).toEqual(['alpha beta gamma', 'alpha Next gamma', 'alpha beta gamma']);
  expect(surface.state().selection.head).toEqual({
    paragraphId: surface.session.paragraphIds()[2048]!,
    offset: 10,
  });
  surface.undo();
  expect(lines()[1]).toBe('alpha Ne gamma');
  surface.redo();
  expect(lines()[1]).toBe('alpha Next gamma');
});

for (const fixed of [true, false]) {
  test(`editing one cell while Bold is still applying preserves its neighbors (fixed widths: ${fixed})`, () => {
    // w:tblLayout (CT_TblLayoutType, §17.4.52). When auto-fit changes
    // a column width, the other cells need the complete table layout.
    const layout = fixed
      ? '<w:tblPr><w:tblW w:w="3400" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>'
      : '';
    const row =
      '<w:tr><w:tc>' + paragraph('cell') + '</w:tc><w:tc>' + paragraph('peer') + '</w:tc></w:tr>';
    const press = open(
      paragraph('start').repeat(4050) +
        '<w:tbl>' +
        layout +
        '<w:tblGrid><w:gridCol w:w="1700"/><w:gridCol w:w="1700"/></w:tblGrid>' +
        row.repeat(32) +
        '</w:tbl>' +
        paragraph('last')
    );
    const paragraphId = surface.session.paragraphIds()[4080]!;
    press(() => surface.toggleRunProperty('b'));
    const at = { paragraphId, offset: 2 };
    surface.setSelection({ anchor: at, head: at });
    surface.enqueueType('XY');
    press(() => surface.deleteBackward());
    if (fixed) expect(surface.session.packageRevision()).toBe(0);
    result();
    const cells = () => surface.session.bodyText().split('\n').slice(4079, 4083);
    expect(cells()).toEqual(['peer', 'ceXll', 'peer', 'cell']);
    expect(surface.state().selection.head).toEqual({ paragraphId, offset: 3 });
    surface.undo();
    expect(cells()[1]).toBe('ceXYll');
    surface.redo();
    expect(cells()[1]).toBe('ceXll');
  });
}

test('Backspace on a smaller range after Bold removes only that range', () => {
  const press = selectWordAfterBold(6, 11);
  press(() => surface.deleteBackward());
  expect(surface.session.packageRevision()).toBe(0);
  expect(scroller.querySelector('.docx-page')!.textContent).toContain('alpha gamma');
  result();
  expect(surface.session.bodyText().split('\n')[0]).toBe('alpha gamma');
  surface.undo();
  expect(surface.session.bodyText().split('\n')[0]).toBe('alpha beta gamma');
});

test('paste at a moved caret after Bold keeps the split and subsequent typing', () => {
  selectWordAfterBold(6, 6);
  clipboardEvent('paste', 'one\ntwo');
  expect(surface.session.packageRevision()).toBe(0);
  surface.enqueueType('!');
  expect(surface.session.packageRevision()).toBe(0);
  expect(scroller.querySelector('.docx-page')!.textContent).toContain('two!beta');
  result();
  expect(surface.session.bodyText().split('\n').slice(0, 3)).toEqual([
    'alpha one',
    'two!beta gamma',
    'alpha beta gamma',
  ]);
  surface.undo();
  surface.undo();
  expect(surface.session.bodyText().split('\n')[0]).toBe('alpha beta gamma');
});

test('rich paste replaces a smaller range without waiting for Bold', () => {
  selectWordAfterBold(6, 10);
  clipboardEvent('paste', 'word', '<p><i>word</i></p>');
  expect(surface.session.packageRevision()).toBe(0);
  expect(scroller.querySelector('.docx-page')!.textContent).toContain('alpha word gamma');
  expect(result()).toContain('<w:i');
  expect(surface.session.bodyText().split('\n')[0]).toBe('alpha word gamma');
});

test('a selection across pages reads the displayed paragraphs without finishing Bold', () => {
  const press = open(paragraph('alpha beta gamma').repeat(4096));
  press(() => surface.toggleRunProperty('b'));
  expect(surface.selectedText()).toBe(Array(4096).fill('alpha beta gamma').join('\n'));
  expect(surface.session.packageRevision()).toBe(0);
});

test('the link dialog reads a backward selection without finishing Bold', () => {
  selectWordAfterBold(10, 6);
  expect(surface.selectedText()).toBe('beta');
  expect(surface.session.packageRevision()).toBe(0);
});

test('the link dialog reads replacement text without finishing the original format', () => {
  replaceBody();
  surface.selectAll();
  expect(surface.selectedText()).toBe('ABC');
  expect(surface.session.packageRevision()).toBe(0);
});

test('a word copied while Bold is still applying includes the pending run properties', () => {
  selectWordAfterBold(6, 10);
  const data = clipboardEvent('copy');
  expect(data.getData('text/plain')).toBe('beta');
  expect(data.getData('text/html')).toContain('bold');
  expect(surface.session.packageRevision()).toBe(0);
  surface.undo();
  expect(surface.session.packageRevision()).toBe(0);
});

test('a word cut during formatting uses the same spacing before and after the edit publishes', () => {
  selectWordAfterBold(6, 10);
  const cut = clipboardEvent('cut');
  expect(cut.getData('text/plain')).toBe('beta');
  expect(surface.session.packageRevision()).toBe(0);
  expect(scroller.querySelector('.docx-page')!.textContent).toStartWith('alpha gamma');
  clipboardEvent('paste', cut.getData('text/plain'), cut.getData('text/html'));
  expect(surface.session.packageRevision()).toBe(0);
  expect(scroller.querySelector('.docx-page')!.textContent).toStartWith('alpha beta gamma');
  result();
  expect(surface.session.bodyText().split('\n')[0]).toBe('alpha beta gamma');
  surface.undo();
  expect(surface.session.bodyText().split('\n')[0]).toBe('alpha gamma');
  surface.undo();
  expect(surface.session.bodyText().split('\n')[0]).toBe('alpha beta gamma');
});

test('a multiline paste follows provisional typing at the live split', () => {
  replaceBody();
  clipboardEvent('paste', 'DE\nFG');
  surface.enqueueType('H');
  expect(surface.session.packageRevision()).toBe(0);
  result();
  expect(surface.session.bodyText()).toBe('ABCDE\nFGH');
  surface.undo();
  expect(surface.session.bodyText()).toBe('ABCDE\nFG');
  surface.undo();
  expect(surface.session.bodyText()).toBe('ABC');
});
test('a rich paste replaces only the selected replacement and retains the paste formatting', () => {
  replaceBody();
  surface.selectAll();
  clipboardEvent('paste', 'XY', '<p><b>XY</b></p>');
  expect(surface.session.packageRevision()).toBe(0);
  expect(result()).toContain('<w:b');
  expect(surface.session.bodyText()).toBe('XY');
  surface.undo();
  expect(surface.session.bodyText()).toBe('ABC');
  surface.redo();
  expect(surface.session.bodyText()).toBe('XY');
});
test('copy and cut of replacement text see the typed characters and their formatting', () => {
  replaceBody();
  surface.selectAll();
  const copy = clipboardEvent('copy');
  expect(copy.getData('text/plain')).toBe('ABC');
  expect(copy.getData('text/html')).toContain('italic');
  expect(surface.session.packageRevision()).toBe(0);
  const cut = clipboardEvent('cut');
  expect(cut.getData('text/plain')).toBe('ABC');
  expect(surface.session.packageRevision()).toBe(0);
  result();
  expect(surface.session.bodyText()).toBe('');
  surface.undo();
  expect(surface.session.bodyText()).toBe('ABC');
});

test('Ctrl+Backspace acts on the last visible word before a bookmark ends', () => {
  const text = 'alpha beta gamma';
  const end =
    '<w:p><w:bookmarkStart w:id="7" w:name="Range"/><w:r><w:t>' +
    text +
    '</w:t></w:r></w:p><w:bookmarkEnd w:id="7"/><w:p/>';
  const press = open(paragraph('x').repeat(4095) + end);
  press(() => surface.toggleRunProperty('i'));
  surface.navigate('right');
  surface.navigate('left');
  press(() => surface.deleteWordBackward());
  expect(surface.session.packageRevision()).toBe(0);
  result();
  expect(surface.session.bodyText().endsWith('alpha beta \n')).toBe(true);
  surface.undo();
  expect(surface.session.bodyText().endsWith(text + '\n')).toBe(true);
  surface.redo();
  expect(surface.session.bodyText().endsWith('alpha beta \n')).toBe(true);
});

test('word deletion in each direction keeps the replacement caret and history', () => {
  const press = open(paragraph('x').repeat(4096));
  press(() => surface.toggleRunProperty('i'));
  surface.enqueueType('alpha beta gamma');
  press(() => surface.deleteWordBackward());
  surface.navigate('documentStart');
  press(() => surface.deleteWordForward());
  expect(surface.session.packageRevision()).toBe(0);
  result();
  expect(surface.session.bodyText()).toBe(' beta ');
  expect(surface.state().selection.head.offset).toBe(0);
  surface.undo();
  expect(surface.session.bodyText()).toBe('alpha beta ');
  surface.undo();
  expect(surface.session.bodyText()).toBe('alpha beta gamma');
});
