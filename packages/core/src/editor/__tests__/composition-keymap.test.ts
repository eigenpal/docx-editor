// KEYS THAT AN INPUT METHOD OWNS DO NOT REACH THE KEYMAP (#2226).
//
// While a composition is active, Backspace edits the composed text, Enter and Tab commit it, and
// Escape cancels it. The keymap acted on these keys too: Backspace that emptied a composition
// also deleted the committed character before it, and Enter split the paragraph ahead of the
// committed syllable. Chromium reports such a key as `isComposing` with `keyCode` 229 (`key` is
// `Process` on some platforms). Safari sends the key that commits a composition after
// `compositionend`, with `keyCode` 229 and `isComposing` false. Of those, only Enter, Escape,
// Backspace, and Delete are the input method's; any other `keyCode` 229 key stays the keymap's.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import type { PaginatedSurface } from '../paginated-surface.ts';
import {
  mount as mountDetached,
  putCaret,
  stubInputPending,
} from './paginated-surface-fixtures.ts';

const paragraph = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
  document.getSelection()?.removeAllRanges();
});

function mount(body: string, caret: number): { surface: PaginatedSurface; pages: HTMLElement } {
  const opened = mountDetached(body);
  document.body.append(opened.container);
  mounted.push(opened);
  putCaret(opened.surface, caret);
  return { surface: opened.surface, pages: opened.container.querySelector('.docx-pages')! };
}

function compositionEvent(type: string, data = ''): CompositionEvent {
  const event = new CompositionEvent(type, { bubbles: true });
  Object.defineProperty(event, 'data', { value: data, configurable: true });
  return event;
}

/** A keydown with the fields an engine sets; happy-dom does not take them all from the init. */
function keyDown(
  pages: HTMLElement,
  fields: {
    key: string;
    keyCode: number;
    isComposing: boolean;
    timeStamp?: number;
    ctrlKey?: boolean;
    metaKey?: boolean;
  }
): KeyboardEvent {
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: fields.key });
  for (const [name, value] of Object.entries(fields))
    Object.defineProperty(event, name, { value, configurable: true });
  pages.dispatchEvent(event);
  return event;
}

/**
 * A composition at the DOM caret, driven as a browser drives it: each step replaces the composed
 * string in the caret's text node. Returns a function that writes a later step.
 */
function startComposition(pages: HTMLElement): (step: string) => void {
  pages.dispatchEvent(compositionEvent('compositionstart'));
  const selection = document.getSelection()!;
  const node = selection.focusNode as Text;
  const start = selection.focusOffset;
  const head = node.data.slice(0, start);
  const tail = node.data.slice(start);
  return (step) => {
    pages.dispatchEvent(compositionEvent('compositionupdate', step));
    node.data = head + step + tail;
    selection.setBaseAndExtent(node, start + step.length, node, start + step.length);
    pages.dispatchEvent(
      new InputEvent('input', { bubbles: true, inputType: 'insertCompositionText', data: step })
    );
  };
}

const CHROMIUM_MAC = { keyCode: 229, isComposing: true } as const;

describe('a key during a composition', () => {
  for (const [name, key] of [
    ['Backspace', 'Backspace'],
    ['Delete', 'Delete'],
    ['Enter', 'Enter'],
    ['Tab', 'Tab'],
  ] as const) {
    test(`${name} leaves the document to the input method`, () => {
      const { surface, pages } = mount(paragraph('cafe'), 4);
      const write = startComposition(pages);
      write('´');
      const revision = surface.state().revision;
      const event = keyDown(pages, { key, ...CHROMIUM_MAC });
      expect(event.defaultPrevented).toBe(false);
      expect(surface.state().revision).toBe(revision);
      expect(surface.session.paragraphIds()).toHaveLength(1);
    });
  }

  test('an arrow key leaves the caret to the input method', () => {
    const { surface, pages } = mount(paragraph('cafe'), 4);
    startComposition(pages)('´');
    const before = surface.state().selection.head;
    const event = keyDown(pages, { key: 'ArrowLeft', ...CHROMIUM_MAC });
    expect(event.defaultPrevented).toBe(false);
    expect(surface.state().selection.head).toEqual(before);
  });

  test('Escape cancels the composition, not the armed format painter', () => {
    const { surface, pages } = mount(paragraph('cafe'), 4);
    expect(surface.formatPainter.press()).toBe(true);
    startComposition(pages)('´');
    const event = keyDown(pages, { key: 'Escape', ...CHROMIUM_MAC });
    expect(event.defaultPrevented).toBe(false);
    expect(surface.formatPainter.state().mode).not.toBe('off');
  });

  test('Backspace that empties a dead-key composition keeps the committed text', () => {
    const { surface, pages } = mount(paragraph('cafe'), 4);
    const write = startComposition(pages);
    write('´');
    keyDown(pages, { key: 'Backspace', ...CHROMIUM_MAC });
    write('');
    pages.dispatchEvent(compositionEvent('compositionend', ''));
    surface.flushPendingInput();
    expect(surface.session.bodyText()).toBe('cafe');
  });

  test('Backspace that empties a Japanese composition keeps the committed text', () => {
    const { surface, pages } = mount(paragraph('テスト'), 3);
    const write = startComposition(pages);
    write('ご');
    keyDown(pages, { key: 'Backspace', ...CHROMIUM_MAC });
    write('');
    pages.dispatchEvent(compositionEvent('compositionend', ''));
    surface.flushPendingInput();
    expect(surface.session.bodyText()).toBe('テスト');
  });

  test('a key the engine does not flag is still skipped while the surface composes', () => {
    const { surface, pages } = mount(paragraph('안녕하세'), 4);
    const write = startComposition(pages);
    write('요');
    const revision = surface.state().revision;
    const event = keyDown(pages, { key: 'Backspace', keyCode: 8, isComposing: false });
    expect(event.defaultPrevented).toBe(false);
    expect(surface.state().revision).toBe(revision);
  });

  test('Tab in a table cell does not move to the next cell', () => {
    const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;
    const { surface, pages } = mount(
      `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${cell('a')}${cell('b')}</w:tr></w:tbl>${paragraph('')}`,
      1
    );
    const before = surface.state().selection.head;
    startComposition(pages)('ㅎ');
    const revision = surface.state().revision;
    const event = keyDown(pages, { key: 'Tab', ...CHROMIUM_MAC });
    expect(event.defaultPrevented).toBe(false);
    expect(surface.state().revision).toBe(revision);
    expect(surface.state().selection.head.paragraphId).toBe(before.paragraphId);
  });
});

describe('the key that commits a composition', () => {
  /** A Japanese conversion committed with Enter, which only commits. Returns its end time. */
  function commitConversion(pages: HTMLElement): number {
    const write = startComposition(pages);
    write('か');
    write('化');
    const end = compositionEvent('compositionend', '化');
    pages.dispatchEvent(end);
    return end.timeStamp;
  }

  test('Enter after compositionend with keyCode 229 commits and does not split', () => {
    const { surface, pages } = mount(paragraph('変'), 1);
    commitConversion(pages);
    const event = keyDown(pages, { key: 'Enter', keyCode: 229, isComposing: false });
    expect(event.defaultPrevented).toBe(false);
    surface.flushPendingInput();
    expect(surface.session.paragraphIds()).toHaveLength(1);
    expect(surface.session.bodyText()).toBe('変化');
  });

  test('the next Enter is the keymap again and splits the paragraph', () => {
    const { surface, pages } = mount(paragraph('変'), 1);
    commitConversion(pages);
    keyDown(pages, { key: 'Enter', keyCode: 229, isComposing: false });
    const event = keyDown(pages, { key: 'Enter', keyCode: 229, isComposing: false });
    expect(event.defaultPrevented).toBe(true);
    expect(surface.session.paragraphIds()).toHaveLength(2);
  });

  test('Tab that commits a syllable also types its tab after the syllable', () => {
    const { surface, pages } = mount(paragraph('안녕하세'), 4);
    const write = startComposition(pages);
    write('요');
    pages.dispatchEvent(compositionEvent('compositionend', '요'));
    const event = keyDown(pages, { key: 'Tab', keyCode: 229, isComposing: false });
    expect(event.defaultPrevented).toBe(true);
    surface.flushPendingInput();
    expect(surface.session.bodyText()).toBe('안녕하세요\t');
  });

  test('Escape that ends a composition does not also disarm the format painter', () => {
    const { surface, pages } = mount(paragraph('cafe'), 4);
    expect(surface.formatPainter.press()).toBe(true);
    const write = startComposition(pages);
    write('´');
    write('');
    pages.dispatchEvent(compositionEvent('compositionend', ''));
    const event = keyDown(pages, { key: 'Escape', keyCode: 229, isComposing: false });
    expect(event.defaultPrevented).toBe(false);
    expect(surface.formatPainter.state().mode).not.toBe('off');
  });

  test("a keyCode 229 key long after the commit is the keymap's", () => {
    const { surface, pages } = mount(paragraph('変'), 1);
    const ended = commitConversion(pages);
    keyDown(pages, { key: 'Enter', keyCode: 229, isComposing: false, timeStamp: ended + 600 });
    expect(surface.session.paragraphIds()).toHaveLength(2);
  });

  test("a keyCode 229 key after another key is the keymap's", () => {
    const { surface, pages } = mount(paragraph('変'), 1);
    commitConversion(pages);
    keyDown(pages, { key: 'ArrowLeft', keyCode: 37, isComposing: false });
    keyDown(pages, { key: 'Enter', keyCode: 229, isComposing: false });
    expect(surface.session.paragraphIds()).toHaveLength(2);
  });

  test("a keyCode 229 key with no composition before it stays the keymap's", () => {
    const { surface, pages } = mount(paragraph('cafe'), 4);
    const event = keyDown(pages, { key: 'Tab', keyCode: 229, isComposing: false });
    expect(event.defaultPrevented).toBe(true);
    expect(surface.session.bodyText()).toBe('cafe\t');
  });

  test('a later Backspace with no composition deletes as before', () => {
    const { surface, pages } = mount(paragraph('cafe'), 4);
    const write = startComposition(pages);
    write('é');
    pages.dispatchEvent(compositionEvent('compositionend', 'é'));
    surface.flushPendingInput();
    expect(surface.session.bodyText()).toBe('cafeé');
    const event = keyDown(pages, { key: 'Backspace', keyCode: 8, isComposing: false });
    expect(event.defaultPrevented).toBe(true);
    expect(surface.session.bodyText()).toBe('cafe');
  });

  test('Enter that the input method passes on splits after the committed text', () => {
    const { surface, pages } = mount(paragraph('안녕하세'), 4);
    const write = startComposition(pages);
    write('요');
    keyDown(pages, { key: 'Enter', ...CHROMIUM_MAC });
    pages.dispatchEvent(compositionEvent('compositionend', '요'));
    pages.dispatchEvent(
      new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        inputType: 'insertParagraph',
      })
    );
    expect(surface.session.paragraphIds()).toHaveLength(2);
    expect(surface.session.bodyText()).toBe('안녕하세요\n');
  });
});

// Chromium on macOS sends Ctrl/Cmd+Enter during a composition as a composing keydown, commits
// the composition, and sends no second keydown. The break goes in after the commit (#2286).
describe('the page-break chord during a composition', () => {
  for (const [name, modifier] of [
    ['Ctrl+Enter', { ctrlKey: true }],
    ['Cmd+Enter', { metaKey: true }],
  ] as const) {
    test(`${name} commits the syllable, then inserts the break once`, () => {
      const { surface, pages } = mount(paragraph('안녕하세'), 4);
      const write = startComposition(pages);
      write('요');
      const event = keyDown(pages, { key: 'Enter', ...CHROMIUM_MAC, ...modifier });
      expect(event.defaultPrevented).toBe(false);
      expect(surface.session.paragraphIds()).toHaveLength(1);
      pages.dispatchEvent(compositionEvent('compositionend', '요'));
      surface.flushPendingInput();
      // The break takes a paragraph of its own, between the text and the empty tail.
      const ids = surface.session.paragraphIds();
      expect(ids).toHaveLength(3);
      expect(surface.session.bodyText()).toBe('안녕하세요\n\f\n');
      expect(surface.state().selection.head).toEqual({ paragraphId: ids[2]!, offset: 0 });
    });
  }

  test('a repeat of the chord after the commit does not insert a second break', () => {
    const { surface, pages } = mount(paragraph('안녕하세'), 4);
    const write = startComposition(pages);
    write('요');
    keyDown(pages, { key: 'Enter', ...CHROMIUM_MAC, ctrlKey: true });
    pages.dispatchEvent(compositionEvent('compositionend', '요'));
    const repeat = keyDown(pages, { key: 'Enter', keyCode: 13, isComposing: false, ctrlKey: true });
    expect(repeat.defaultPrevented).toBe(true);
    expect(surface.session.paragraphIds()).toHaveLength(3);
    // The next press is the user's again: it adds one more break paragraph.
    keyDown(pages, { key: 'Enter', keyCode: 13, isComposing: false, ctrlKey: true });
    expect(surface.session.paragraphIds()).toHaveLength(4);
  });

  test('the chord as the commit key after compositionend inserts the break', () => {
    const { surface, pages } = mount(paragraph('変'), 1);
    const write = startComposition(pages);
    write('か');
    write('化');
    pages.dispatchEvent(compositionEvent('compositionend', '化'));
    keyDown(pages, { key: 'Enter', keyCode: 229, isComposing: false, ctrlKey: true });
    surface.flushPendingInput();
    expect(surface.session.paragraphIds()).toHaveLength(3);
    expect(surface.session.bodyText()).toBe('変化\n\f\n');
  });

  test('a cancelled composition still takes the break, at the caret', () => {
    const { surface, pages } = mount(paragraph('cafe'), 4);
    const write = startComposition(pages);
    write('´');
    keyDown(pages, { key: 'Enter', ...CHROMIUM_MAC, ctrlKey: true });
    write('');
    pages.dispatchEvent(compositionEvent('compositionend', ''));
    surface.flushPendingInput();
    expect(surface.session.bodyText()).toBe('cafe\n\f\n');
  });

  test('a chord that the input method does not commit on leaves no break for a later commit', () => {
    const { surface, pages } = mount(paragraph('안녕하세'), 4);
    const write = startComposition(pages);
    write('ㅇ');
    keyDown(pages, { key: 'Enter', ...CHROMIUM_MAC, ctrlKey: true });
    // The composition goes on, and a plain Enter commits it later.
    keyDown(pages, { key: 'ㅛ', ...CHROMIUM_MAC });
    write('요');
    keyDown(pages, { key: 'Enter', ...CHROMIUM_MAC });
    pages.dispatchEvent(compositionEvent('compositionend', '요'));
    surface.flushPendingInput();
    expect(surface.session.bodyText()).toBe('안녕하세요');
  });

  test('a plain Enter during a composition inserts no page break', () => {
    const { surface, pages } = mount(paragraph('안녕하세'), 4);
    const write = startComposition(pages);
    write('요');
    keyDown(pages, { key: 'Enter', ...CHROMIUM_MAC });
    pages.dispatchEvent(compositionEvent('compositionend', '요'));
    surface.flushPendingInput();
    expect(surface.session.paragraphIds()).toHaveLength(1);
  });
});

describe('Backspace immediately after compositionend', () => {
  for (const offset of [2, 3]) {
    test(`clears the last jamo at offset ${offset} before the next deletion`, async () => {
      const second = '<w:p><w:pPr><w:pageBreakBefore/></w:pPr><w:r><w:t>tail</w:t></w:r></w:p>';
      const { surface, pages } = mount(paragraph('가나다') + second, offset);
      const untouched = pages.querySelectorAll('.docx-line')[1]!;
      expect(untouched.textContent).toBe('tail');
      const write = startComposition(pages);
      write('라');
      keyDown(pages, { key: 'Backspace', ...CHROMIUM_MAC });
      write('ㄹ');
      expect(pages.querySelector('.docx-line')!.textContent).toBe(
        offset === 2 ? '가나ㄹ다' : '가나다ㄹ'
      );
      keyDown(pages, { key: 'Backspace', ...CHROMIUM_MAC });
      write('ㄹ');
      pages.dispatchEvent(compositionEvent('compositionend', 'ㄹ'));

      // The plain keydown commits and deletes the jamo before either edit paints.
      const backspace = () => keyDown(pages, { key: 'Backspace', keyCode: 8, isComposing: false });
      const restore = stubInputPending();
      try {
        expect(backspace().defaultPrevented).toBe(true);
      } finally {
        restore();
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(surface.session.bodyText()).toBe('가나다\ntail');
      expect(pages.querySelectorAll('.docx-line')[1]).toBe(untouched);
      expect(surface.state().selection.head.offset).toBe(offset);
      expect(pages.querySelector('.docx-line')!.textContent).toBe('가나다');
      expect(document.getSelection()!.focusOffset).toBe(offset);
      backspace();
      expect(surface.session.bodyText()).toBe(offset === 2 ? '가다\ntail' : '가나\ntail');
    });
  }
});
