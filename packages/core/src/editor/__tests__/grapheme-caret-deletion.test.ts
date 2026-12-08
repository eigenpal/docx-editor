// An emoji is one character to the caret, also when it is more than one UTF-16 unit: a surrogate
// pair (U+1F600), a skin-tone sequence, a flag, or a base with a variation selector. One
// Backspace or Delete removes it whole, an arrow press steps over it, and a keyboard range that
// names it deletes only it.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { paragraphTextOf } from '@docx-editor.dev/core/store';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx } from './paginated-surface-fixtures.ts';

const EMOJI: readonly (readonly [string, string])[] = [
  ['surrogate pair', '\u{1F600}'],
  ['skin-tone sequence', '\u{1F44D}\u{1F3FD}'],
  ['flag', '\u{1F1F7}\u{1F1FA}'],
  ['variation selector', '\u{2764}\u{FE0F}'],
];

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
  document.getSelection()?.removeAllRanges();
});

function mount(text: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(
    container,
    docx(`<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`),
    { scale: 1 }
  );
  if (!opened.ok) throw new Error(opened.reason);
  mounted.push({ surface: opened.surface, container });
  const surface = opened.surface;
  const paragraphId = surface.session.paragraphIds()[0]!;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  return {
    surface,
    container,
    pages,
    paragraphId,
    text: () => paragraphTextOf(surface.session.part(), paragraphId),
    head: () => surface.state().selection.head.offset,
    press: (key: string) =>
      pages.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })),
    caret: (offset: number) =>
      surface.setSelection({
        anchor: { paragraphId, offset },
        head: { paragraphId, offset },
      }),
  };
}

/** The painted text node holding model `offset`, and the offset inside it. */
function domPoint(pages: HTMLElement, paragraphId: string, offset: number): [Text, number] {
  for (const element of pages.querySelectorAll<HTMLElement>('[data-paragraph-id][data-start]')) {
    if (element.dataset.paragraphId !== paragraphId) continue;
    const start = Number(element.dataset.start);
    const node = element.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) continue;
    if (offset >= start && offset <= start + (node as Text).data.length)
      return [node as Text, offset - start];
  }
  throw new Error(`no painted text at ${paragraphId}:${offset}`);
}

describe.each(EMOJI)('a %s', (_, emoji) => {
  const text = `ab${emoji}cd`;
  const after = 2 + emoji.length;

  test('Backspace after it removes it whole, and undo restores it', () => {
    const host = mount(text);
    host.caret(after);
    host.surface.deleteBackward();
    expect(host.text()).toBe('abcd');
    expect(host.head()).toBe(2);
    host.surface.undo();
    expect(host.text()).toBe(text);
  });

  test('Delete before it removes it whole', () => {
    const host = mount(text);
    host.caret(2);
    host.surface.deleteForward();
    expect(host.text()).toBe('abcd');
    expect(host.head()).toBe(2);
  });

  test('one arrow press steps over it', () => {
    const host = mount(text);
    host.caret(2);
    host.press('ArrowRight');
    expect(host.head()).toBe(after);
    host.press('ArrowLeft');
    expect(host.head()).toBe(2);
  });

  test('a keyboard range that names it deletes it and nothing before it', () => {
    // An Android keyboard deletes through `beforeinput` with a target range over the emoji.
    const host = mount(text);
    host.caret(after);
    const [startNode, startOffset] = domPoint(host.pages, host.paragraphId, 2);
    const [endNode, endOffset] = domPoint(host.pages, host.paragraphId, after);
    const event = new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType: 'deleteContentBackward',
    });
    const range = { startContainer: startNode, startOffset, endContainer: endNode, endOffset };
    Object.defineProperty(event, 'getTargetRanges', {
      value: () => [{ ...range, collapsed: false }],
    });
    host.pages.dispatchEvent(event);
    expect(host.text()).toBe('abcd');
    expect(host.head()).toBe(2);
  });
});

test('Backspace removes emoji one at a time, then the letter before them', () => {
  const host = mount('X\u{1F600}\u{1F44D}\u{1F3FD}Y');
  host.caret(host.text().length);
  const seen: string[] = [];
  for (let press = 0; press < 4; press += 1) {
    host.surface.deleteBackward();
    seen.push(host.text());
  }
  expect(seen).toEqual(['X\u{1F600}\u{1F44D}\u{1F3FD}', 'X\u{1F600}', 'X', '']);
});

// A base letter with combining marks is one grapheme to the caret, but Backspace removes the
// last mark only, so a reader corrects a vowel sign or a point without retyping the letter.
const MARKED: readonly (readonly [string, string, string])[] = [
  ['Devanagari vowel sign', '\u{915}\u{93F}', '\u{915}'],
  ['Thai vowel', '\u{E01}\u{E34}', '\u{E01}'],
  ['Hebrew points', '\u{5E9}\u{5B8}\u{5C1}', '\u{5E9}\u{5B8}'],
  ['decomposed accent', 'e\u{301}', 'e'],
];

describe.each(MARKED)('a %s', (_, cluster, afterBackspace) => {
  const text = `ab${cluster}cd`;
  const after = 2 + cluster.length;

  test('Backspace after it removes its last mark only', () => {
    const host = mount(text);
    host.caret(after);
    host.surface.deleteBackward();
    expect(host.text()).toBe(`ab${afterBackspace}cd`);
    expect(host.head()).toBe(after - 1);
  });

  test('Delete before it removes it whole', () => {
    const host = mount(text);
    host.caret(2);
    host.surface.deleteForward();
    expect(host.text()).toBe('abcd');
  });

  test('one arrow press steps over it', () => {
    const host = mount(text);
    host.caret(2);
    host.press('ArrowRight');
    expect(host.head()).toBe(after);
  });
});

test('a keyboard range over one combining mark deletes only that mark', () => {
  const cluster = '\u{915}\u{93F}';
  const host = mount(`ab${cluster}cd`);
  host.caret(4);
  const [startNode, startOffset] = domPoint(host.pages, host.paragraphId, 3);
  const [endNode, endOffset] = domPoint(host.pages, host.paragraphId, 4);
  const event = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: 'deleteContentBackward',
  });
  const range = { startContainer: startNode, startOffset, endContainer: endNode, endOffset };
  Object.defineProperty(event, 'getTargetRanges', {
    value: () => [{ ...range, collapsed: false }],
  });
  host.pages.dispatchEvent(event);
  expect(host.text()).toBe('ab\u{915}cd');
  expect(host.head()).toBe(3);
});

test('a forward keyboard range over a marked letter deletes only that letter', () => {
  const host = mount('abe\u0301cd');
  host.caret(2);
  const [startNode, startOffset] = domPoint(host.pages, host.paragraphId, 2);
  const [endNode, endOffset] = domPoint(host.pages, host.paragraphId, 4);
  const event = new InputEvent('beforeinput', {
    bubbles: true,
    cancelable: true,
    inputType: 'deleteContentForward',
  });
  const range = { startContainer: startNode, startOffset, endContainer: endNode, endOffset };
  Object.defineProperty(event, 'getTargetRanges', {
    value: () => [{ ...range, collapsed: false }],
  });
  host.pages.dispatchEvent(event);
  expect(host.text()).toBe('abcd');
  expect(host.head()).toBe(2);
});
