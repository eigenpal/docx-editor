// The engine surface opens a note from its reference for every gesture, with no adapter chrome:
// a tap, a click from assistive technology (`detail` 0), and a double click slower than the
// engine's multi-click window. Real DOM events on a mounted surface.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { PaginatedSurface } from '../paginated-surface.ts';
import {
  BODY_POINT,
  mockPagesRect,
  mount,
  noteDoc,
  noteRef,
  press,
} from './note-surface-fixture.ts';

/** Longer than the engine's multi-click window, and shorter than a slow system double click. */
const SLOW_GAP_MS = 800;

const realNow = Date.now;
let now = 0;
beforeEach(() => {
  now = realNow();
  Date.now = () => now;
});
afterEach(() => {
  Date.now = realNow;
});

const pagesOf = (container: HTMLElement): HTMLElement =>
  container.querySelector<HTMLElement>('.docx-pages')!;

function click(target: HTMLElement, detail: number, init: MouseEventInit = {}): MouseEvent {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, detail, ...init });
  target.dispatchEvent(event);
  return event;
}

/** A tap: touch keeps the browser's panning, so only `pointerdown` and `click` reach the pages. */
function tap(target: HTMLElement): MouseEvent {
  const pointer = { bubbles: true, cancelable: true, button: 0, pointerId: 2 };
  target.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, pointerType: 'touch' }));
  target.dispatchEvent(new PointerEvent('pointerup', { ...pointer, pointerType: 'touch' }));
  return click(target, 1);
}

/**
 * A mouse double click as the browser sends it: two presses and clicks, then `dblclick`. The
 * engine captures the pointer on a press, so the clicks go to the pages layer. Each target is
 * read again for its press, because a navigation repaints the pages.
 */
function mouseDoubleClick(
  container: HTMLElement,
  targets: readonly [() => HTMLElement, () => HTMLElement],
  gapMs: number,
  init: { shiftKey?: boolean; clientX?: number; clientY?: number } = {}
): MouseEvent {
  now += 10_000;
  const { shiftKey: _shiftKey, ...point } = init;
  for (const [index, target] of targets.entries()) {
    if (index > 0) now += gapMs;
    press(target(), index > 0 ? init : point);
    click(pagesOf(container), index + 1, index > 0 ? init : {});
  }
  const event = new MouseEvent('dblclick', {
    bubbles: true,
    cancelable: true,
    detail: 2,
    ...init,
  });
  pagesOf(container).dispatchEvent(event);
  return event;
}

/** The centre of the first span of the first note on page 1: its mark, in client points. */
function markPoint(surface: PaginatedSurface): { clientX: number; clientY: number } {
  const page = surface.layout().pages[0]!;
  const note = page.footnotes!.notes[0]!;
  const paragraph = note.fragments.find((block) => block.kind === 'paragraph');
  if (paragraph?.kind !== 'paragraph') throw new Error('the note has no paragraph');
  const line = paragraph.lines[0]!;
  const span = line.spans[0]!;
  return {
    clientX: page.box.x + note.box.x + span.box.x + span.box.width / 2,
    clientY: page.box.y + note.box.y + line.box.y + line.box.height / 2,
  };
}

/** Open the note and move the caret off its start, where a second entry would put it back. */
function openNoteWithCaret(surface: PaginatedSurface) {
  expect(surface.enterNote('footnote:1')).toBe(true);
  surface.navigate('right');
  return surface.state().selection.head;
}

describe('note reference clicks on the engine surface', () => {
  test('a tap on a reference opens its note at once, and a tap on its mark returns', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    const event = tap(noteRef(container));
    expect(event.defaultPrevented).toBe(true);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    tap(container.querySelector<HTMLElement>('[data-docx-note-mark-back]')!);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('a click from assistive technology opens the note and returns', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    expect(click(noteRef(container), 0).defaultPrevented).toBe(true);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    click(container.querySelector<HTMLElement>('[data-docx-note-mark-back]')!, 0);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('one mouse click on a reference keeps the body', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    press(noteRef(container));
    click(pagesOf(container), 1);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('a double click slower than the engine window opens the note and returns', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    const ref = () => noteRef(container);
    const event = mouseDoubleClick(container, [ref, ref], SLOW_GAP_MS);
    expect(event.defaultPrevented).toBe(true);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    const mark = () => container.querySelector<HTMLElement>('[data-docx-note-mark-back]')!;
    // Off the body text, so the first press does not leave the note on its own.
    now += 10_000;
    for (const index of [0, 1]) {
      if (index > 0) now += SLOW_GAP_MS;
      press(mark(), { clientX: 10, clientY: 10 });
      click(pagesOf(container), index + 1);
    }
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    pagesOf(container).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('a fast double click navigates once: the press lane takes it, and dblclick does not', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    now += 10_000;
    press(noteRef(container));
    click(pagesOf(container), 1);
    now += 100;
    press(noteRef(container));
    click(pagesOf(container), 2);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    // A second entry would put the caret back at the start of the note.
    surface.navigate('right');
    const caret = surface.state().selection.head;
    const dblclick = new MouseEvent('dblclick', { bubbles: true, cancelable: true, detail: 2 });
    pagesOf(container).dispatchEvent(dblclick);
    expect(dblclick.defaultPrevented).toBe(false);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    expect(surface.state().selection.head).toEqual(caret);
    surface.destroy();
  });

  test('a double tap opens the note once', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    tap(noteRef(container));
    surface.navigate('right');
    const caret = surface.state().selection.head;
    expect(tap(noteRef(container)).defaultPrevented).toBe(false);
    pagesOf(container).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    expect(surface.state().selection.head).toEqual(caret);
    surface.destroy();
  });

  test('viewing mode opens no note: a tap, a click without a press, or a slow double click', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    surface.setEditingMode('view');
    tap(noteRef(container));
    click(noteRef(container), 0);
    const ref = () => noteRef(container);
    mouseDoubleClick(container, [ref, ref], SLOW_GAP_MS);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('the reference of the open note: a tap, a click, or a slow double click keeps the caret', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    const caret = openNoteWithCaret(surface);
    tap(noteRef(container));
    click(noteRef(container), 0);
    const ref = () => noteRef(container);
    mouseDoubleClick(container, [ref, ref], SLOW_GAP_MS);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    expect(surface.state().selection.head).toEqual(caret);
    surface.destroy();
  });

  test('a slow double click across two references, or a Shift one, opens no note', () => {
    const { container, surface } = mount(noteDoc('Note text', 2));
    mockPagesRect(container);
    const first = () => noteRef(container, 'footnote:1');
    const second = () => noteRef(container, 'footnote:2');
    mouseDoubleClick(container, [first, second], SLOW_GAP_MS);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    mouseDoubleClick(container, [first, first], SLOW_GAP_MS, { shiftKey: true });
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    surface.destroy();
  });

  test('native pointer mode: one click keeps the body, and a dblclick or a tap opens once', () => {
    const { container, surface } = mount(noteDoc(), { pointer: 'native' });
    mockPagesRect(container);
    press(noteRef(container));
    click(noteRef(container), 1);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    const ref = () => noteRef(container);
    const event = mouseDoubleClick(container, [ref, ref], 100);
    expect(event.defaultPrevented).toBe(true);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    // A second entry would put the caret back at the start of the note.
    surface.navigate('right');
    const caret = surface.state().selection.head;
    pagesOf(container).dispatchEvent(new MouseEvent('dblclick', { bubbles: true, detail: 2 }));
    expect(surface.state().selection.head).toEqual(caret);
    surface.exitNote();
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    expect(tap(noteRef(container)).defaultPrevented).toBe(true);
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    surface.navigate('right');
    const tapCaret = surface.state().selection.head;
    expect(tap(noteRef(container)).defaultPrevented).toBe(false);
    expect(surface.state().selection.head).toEqual(tapCaret);
    surface.destroy();
  });

  test('a drag from the reference of the open note selects once it passes the click slop', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    const caret = openNoteWithCaret(surface);
    const pointer = { bubbles: true, cancelable: true, button: 0, pointerId: 1 };
    const down = (init: PointerEventInit): void => {
      noteRef(container).dispatchEvent(
        new PointerEvent('pointerdown', { ...pointer, pointerType: 'mouse', ...init })
      );
    };
    // The primary button stays down through the moves.
    const move = (type: string, init: PointerEventInit): void => {
      const buttons = type === 'pointermove' ? 1 : 0;
      document.dispatchEvent(
        new PointerEvent(type, { ...pointer, pointerType: 'mouse', buttons, ...init })
      );
    };
    // A press, and a move inside the slop, keep the note and its caret.
    now += 10_000;
    down(BODY_POINT);
    move('pointermove', { clientX: BODY_POINT.clientX + 3, clientY: BODY_POINT.clientY });
    move('pointerup', { clientX: BODY_POINT.clientX + 3, clientY: BODY_POINT.clientY });
    expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
    expect(surface.state().selection.head).toEqual(caret);
    // A move past the slop starts the ordinary selection from where the press began.
    now += 10_000;
    down(BODY_POINT);
    move('pointermove', { clientX: 0, clientY: BODY_POINT.clientY });
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    const { anchor, head } = surface.state().selection;
    expect(anchor.paragraphId).toBe(head.paragraphId);
    expect(head.offset).toBe(0);
    expect(anchor.offset).toBeGreaterThan(0);
    move('pointerup', { clientX: 0, clientY: BODY_POINT.clientY });
    surface.destroy();
  });

  test('a double click on the mark of a closed note opens the note and stays there', () => {
    for (const gapMs of [100, SLOW_GAP_MS]) {
      const { container, surface } = mount(noteDoc());
      mockPagesRect(container);
      const point = markPoint(surface);
      const mark = () => container.querySelector<HTMLElement>('[data-docx-note-mark-back]')!;
      const event = mouseDoubleClick(container, [mark, mark], gapMs, point);
      expect(event.defaultPrevented).toBe(false);
      expect(surface.activeScope()).toEqual({ kind: 'note', id: 'footnote:1' });
      // With the note open, a double click on the mark returns to the body.
      mouseDoubleClick(container, [mark, mark], gapMs, point);
      expect(surface.activeScope()).toEqual({ kind: 'body' });
      surface.destroy();
    }
  });

  test('destroy removes the click listeners', () => {
    const { container, surface } = mount(noteDoc());
    mockPagesRect(container);
    const pages = pagesOf(container);
    const ref = noteRef(container);
    surface.destroy();
    pages.append(ref);
    expect(click(ref, 0).defaultPrevented).toBe(false);
  });
});
