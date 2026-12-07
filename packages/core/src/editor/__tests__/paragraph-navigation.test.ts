// Paragraph motion: Ctrl+Up/Down moves from paragraph start to paragraph start, Option+Up/Down
// moves to the paragraph start or end, and Cmd+Up/Down keeps the document edges. A paragraph
// is `w:p` (ECMA-376 Part 1 §17.3.1.22).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { caretStops, moveCaret } from '@docx-editor.dev/core/layout';
import { caretKeyCommand } from '../caret-key-command.ts';
import { mount, paragraph, putCaret } from './paginated-surface-fixtures.ts';

const keys = (key: string, modifiers: Partial<Record<'alt' | 'ctrl' | 'meta', boolean>> = {}) => ({
  key,
  altKey: modifiers.alt ?? false,
  ctrlKey: modifiers.ctrl ?? false,
  metaKey: modifiers.meta ?? false,
});

describe('caretKeyCommand', () => {
  test('Ctrl+Up/Down moves by paragraph start', () => {
    expect(caretKeyCommand(keys('ArrowUp', { ctrl: true }))).toBe('paragraphStart');
    expect(caretKeyCommand(keys('ArrowDown', { ctrl: true }))).toBe('nextParagraphStart');
  });

  test('Option+Up/Down moves to the paragraph start or end', () => {
    expect(caretKeyCommand(keys('ArrowUp', { alt: true }))).toBe('paragraphStart');
    expect(caretKeyCommand(keys('ArrowDown', { alt: true }))).toBe('paragraphEnd');
  });

  test('Cmd+Up/Down and Ctrl+Home/End keep the document edges', () => {
    expect(caretKeyCommand(keys('ArrowUp', { meta: true }))).toBe('documentStart');
    expect(caretKeyCommand(keys('ArrowDown', { meta: true }))).toBe('documentEnd');
    expect(caretKeyCommand(keys('Home', { ctrl: true }))).toBe('documentStart');
    expect(caretKeyCommand(keys('End', { ctrl: true }))).toBe('documentEnd');
    expect(caretKeyCommand(keys('ArrowDown'))).toBe('down');
  });
});

describe('paragraph motion on the surface', () => {
  const body = paragraph('alpha one') + paragraph('beta two') + paragraph('gamma three');

  function at(surface: ReturnType<typeof mount>['surface']) {
    const { head } = surface.state().selection;
    return [surface.session.paragraphIds().indexOf(head.paragraphId), head.offset];
  }

  test('nextParagraphStart goes to the start of each next paragraph, then to the last end', () => {
    const { surface } = mount(body);
    try {
      putCaret(surface, 3);
      surface.navigate('nextParagraphStart');
      expect(at(surface)).toEqual([1, 0]);
      surface.navigate('nextParagraphStart');
      expect(at(surface)).toEqual([2, 0]);
      surface.navigate('nextParagraphStart');
      expect(at(surface)).toEqual([2, 'gamma three'.length]);
      expect(surface.state().revision).toBe(0);
    } finally {
      surface.destroy();
    }
  });

  test('paragraphStart goes to the paragraph start, then to the previous start', () => {
    const { surface } = mount(body);
    try {
      putCaret(surface, 4, 2);
      surface.navigate('paragraphStart');
      expect(at(surface)).toEqual([2, 0]);
      surface.navigate('paragraphStart');
      expect(at(surface)).toEqual([1, 0]);
      surface.navigate('paragraphStart');
      surface.navigate('paragraphStart');
      expect(at(surface)).toEqual([0, 0]);
    } finally {
      surface.destroy();
    }
  });

  test('paragraphEnd goes to the paragraph end, then to the next end', () => {
    const { surface } = mount(body);
    try {
      putCaret(surface, 2);
      surface.navigate('paragraphEnd');
      expect(at(surface)).toEqual([0, 'alpha one'.length]);
      surface.navigate('paragraphEnd');
      expect(at(surface)).toEqual([1, 'beta two'.length]);
    } finally {
      surface.destroy();
    }
  });

  test('a Shift motion extends the selection by paragraph', () => {
    const { surface } = mount(body);
    try {
      putCaret(surface, 3);
      surface.navigate('nextParagraphStart', true);
      const { anchor, head } = surface.state().selection;
      expect(anchor.offset).toBe(3);
      expect(head).toEqual({ paragraphId: surface.session.paragraphIds()[1]!, offset: 0 });
    } finally {
      surface.destroy();
    }
  });

  test('empty, right-to-left, and hidden paragraphs', () => {
    const rtl = '\u0645\u0631\u062d\u0628\u0627 \u0628\u0643\u0645';
    const { surface } = mount(
      paragraph('alpha') +
        '<w:p/>' +
        `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr><w:t>${rtl}</w:t></w:r></w:p>` +
        '<w:p><w:pPr><w:rPr><w:vanish/></w:rPr></w:pPr><w:r><w:rPr><w:vanish/></w:rPr><w:t>gone</w:t></w:r></w:p>' +
        paragraph('omega')
    );
    try {
      putCaret(surface, 0);
      const down: unknown[] = [];
      for (let press = 0; press < 4; press += 1) {
        surface.navigate('nextParagraphStart');
        down.push(at(surface));
      }
      // The hidden paragraph has no caret stops, so the motion passes over it.
      expect(down).toEqual([
        [1, 0],
        [2, 0],
        [4, 0],
        [4, 'omega'.length],
      ]);
      putCaret(surface, 0);
      const ends: unknown[] = [];
      for (let press = 0; press < 4; press += 1) {
        surface.navigate('paragraphEnd');
        ends.push(at(surface));
      }
      expect(ends).toEqual([
        [0, 5],
        [1, 0],
        [2, rtl.length],
        [4, 'omega'.length],
      ]);
    } finally {
      surface.destroy();
    }
  });

  test('Shift with the paragraph keys extends the selection outside a table', () => {
    const { surface, container } = mount(body);
    document.body.append(container);
    try {
      const pages = container.querySelector<HTMLElement>('.docx-pages')!;
      const press = (init: KeyboardEventInit) =>
        pages.dispatchEvent(
          new KeyboardEvent('keydown', { bubbles: true, cancelable: true, shiftKey: true, ...init })
        );
      putCaret(surface, 3);
      press({ key: 'ArrowDown', ctrlKey: true });
      expect(at(surface)).toEqual([1, 0]);
      press({ key: 'ArrowDown', altKey: true });
      expect(at(surface)).toEqual([1, 'beta two'.length]);
      expect(surface.state().selection.anchor.offset).toBe(3);
    } finally {
      surface.destroy();
      container.remove();
    }
  });

  test('table cell paragraphs are paragraphs in reading order', () => {
    const cell = (text: string) => `<w:tc>${paragraph(text)}</w:tc>`;
    const { surface } = mount(
      paragraph('before') +
        `<w:tbl><w:tr>${cell('left cell')}${cell('right cell')}</w:tr></w:tbl>` +
        paragraph('after')
    );
    try {
      putCaret(surface, 2);
      const ids = surface.session.paragraphIds();
      const visited: string[] = [];
      for (let press = 0; press < 3; press += 1) {
        surface.navigate('nextParagraphStart');
        visited.push(surface.state().selection.head.paragraphId);
      }
      expect(visited).toEqual([ids[1]!, ids[2]!, ids[3]!]);
    } finally {
      surface.destroy();
    }
  });
});

describe('moveCaret with story stops', () => {
  test('moves by paragraph within the stops a story gives', () => {
    const { surface } = mount(paragraph('one') + paragraph('two') + paragraph('three'));
    try {
      const layout = surface.layout();
      const stops = caretStops(layout).filter(
        (stop) => stop.position.paragraphId !== surface.session.paragraphIds()[0]
      );
      const second = surface.session.paragraphIds()[1]!;
      const moved = moveCaret(
        layout,
        { paragraphId: second, offset: 1 },
        'nextParagraphStart',
        null,
        {
          stops,
        }
      );
      expect(moved?.position).toEqual({
        paragraphId: surface.session.paragraphIds()[2]!,
        offset: 0,
      });
      const back = moveCaret(layout, { paragraphId: second, offset: 0 }, 'paragraphStart', null, {
        stops,
      });
      // The first paragraph is outside the story's stops: the caret stays at its start.
      expect(back?.position).toEqual({ paragraphId: second, offset: 0 });
    } finally {
      surface.destroy();
    }
  });
});
