// Range actions near the end of a long document read only the paragraphs they act on.
//
// Each test counts reads of the layout's body order while the real action runs: copy, a
// tracked replacement and paste, an arrow collapse on a right-to-left line, and a text drag
// from its press to its drop. A scan of the order from its start reads every earlier
// paragraph, so it shows as hundreds of reads. Each test also checks the result, the
// reversed selection, Undo, Redo, and the saved and reopened document.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { unzipSync, strFromU8 } from 'fflate';
import { documentOrder } from '../../layout/document-order.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { moveSelectedText, previewTextDrop } from '../surface-text-move.ts';
import { docx } from './paginated-surface-fixtures.ts';
import { clientOf, move, press, release, stubRect } from './surface-pointer-harness.ts';

const SIZE = 400;
// The selected paragraphs, a few lookups, and the planner's edge reads. A scan reads hundreds.
const LIMIT = 24;

const plain = (text: string) =>
  `<w:p><w:r><w:rPr><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
// w:bidi (CT_OnOff, ECMA-376 Part 1 §17.3.1.6) and w:rtl (CT_OnOff, §17.3.2.30).
const rtl = (text: string) =>
  `<w:p><w:pPr><w:bidi/></w:pPr><w:r><w:rPr><w:rtl/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const RTL_TEXT = 'אבג ABC דהו';
const textOf = (index: number) => `Paragraph ${index} alpha beta gamma.`;

function body(): string {
  const paragraphs = Array.from({ length: SIZE }, (_, index) => plain(textOf(index)));
  return paragraphs.join('') + rtl(RTL_TEXT);
}

const open: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of open.splice(0)) {
    surface.destroy();
    container.remove();
  }
  document.getSelection()?.removeAllRanges();
});

function mount(bytes: Uint8Array, suggest = false) {
  const container = document.createElement('div');
  document.body.append(container);
  const result = mountPaginatedSurface(
    container,
    bytes,
    suggest ? { scale: 1, author: 'Reviewer', editingMode: 'suggest' } : { scale: 1 }
  );
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  open.push({ surface: result.surface, container });
  return { surface: result.surface, container };
}

/** Reads of the current body order's slots while `run` runs. Restores every slot. */
function orderReads<T>(surface: PaginatedSurface, run: () => T): { value: T; reads: number } {
  const order = documentOrder(surface.layout());
  expect(order.length).toBe(SIZE + 1);
  const slots = order.map((_, index) => Object.getOwnPropertyDescriptor(order, index)!);
  let reads = 0;
  try {
    slots.forEach((slot, index) =>
      Object.defineProperty(order, index, {
        configurable: true,
        enumerable: slot.enumerable,
        get() {
          reads += 1;
          return slot.value;
        },
      })
    );
    return { value: run(), reads };
  } finally {
    slots.forEach((slot, index) => Object.defineProperty(order, index, slot));
  }
}

function select(surface: PaginatedSurface, from: number, to: number, reversed: boolean): void {
  const ids = surface.session.paragraphIds();
  const start = { paragraphId: ids[from]!, offset: 2 };
  const end = { paragraphId: ids[to]!, offset: 3 };
  surface.setSelection(reversed ? { anchor: end, head: start } : { anchor: start, head: end });
}

const documentXml = (bytes: Uint8Array) => strFromU8(unzipSync(bytes)['word/document.xml']!);

/** The saved document opens again with the same text. */
function expectReopens(surface: PaginatedSurface): string {
  const saved = surface.save();
  expect(mount(saved).surface.session.bodyText()).toBe(surface.session.bodyText());
  return documentXml(saved);
}

const FIRST = SIZE - 12;
const LAST = SIZE - 10;

describe.each([false, true])('reversed selection: %p', (reversed) => {
  test('copy reads only the copied paragraphs of the order', () => {
    const { surface } = mount(docx(body()));
    select(surface, FIRST, LAST, reversed);
    const { value, reads } = orderReads(surface, () => surface.copyFlavours());
    expect(value.text).toBe(
      [textOf(FIRST).slice(2), textOf(FIRST + 1), textOf(LAST).slice(0, 3)].join('\n')
    );
    expect(reads).toBeLessThanOrEqual(LIMIT);
  });

  test('a tracked replacement and a tracked paste locate the range without a scan', () => {
    const { surface } = mount(docx(body()), true);
    const original = surface.session.bodyText();
    select(surface, FIRST, LAST, reversed);
    expect(orderReads(surface, () => surface.type('x')).reads).toBeLessThanOrEqual(LIMIT);
    const typed = surface.session.bodyText();
    let xml = expectReopens(surface);
    // w:ins (CT_RunTrackChange, §17.13.5.18) and w:del (CT_RunTrackChange, §17.13.5.14).
    expect(xml).toContain('<w:ins ');
    expect(xml).toContain('<w:del ');
    surface.undo();
    expect(surface.session.bodyText()).toBe(original);
    surface.redo();
    expect(surface.session.bodyText()).toBe(typed);
    surface.undo();

    select(surface, FIRST, LAST, reversed);
    const pasted = orderReads(surface, () => surface.pasteRich('one\ntwo', null));
    expect(pasted.value).toBe(true);
    expect(pasted.reads).toBeLessThanOrEqual(LIMIT);
    xml = expectReopens(surface);
    expect(xml).toContain('>one<');
    expect(xml).toContain('>two<');
    surface.undo();
    expect(surface.session.bodyText()).toBe(original);
  });

  test('an arrow key collapses a right-to-left selection without a scan', () => {
    const { surface } = mount(docx(body()));
    const id = surface.session.paragraphIds().at(-1)!;
    const set = () => {
      const start = { paragraphId: id, offset: 0 };
      const end = { paragraphId: id, offset: 5 };
      surface.setSelection(reversed ? { anchor: end, head: start } : { anchor: start, head: end });
    };
    set();
    expect(orderReads(surface, () => surface.navigate('left')).reads).toBeLessThanOrEqual(2);
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 4 });
    set();
    expect(orderReads(surface, () => surface.navigate('right')).reads).toBeLessThanOrEqual(2);
    expect(surface.state().selection.head).toEqual({ paragraphId: id, offset: 0 });
  });

  test('a drop preview and a move compare points without a scan', () => {
    const { surface } = mount(docx(body()));
    const host = {
      surface,
      paragraphOrder: () => documentOrder(surface.layout()),
      copy: () => surface.copyFlavours(),
    };
    const ids = surface.session.paragraphIds();
    const target = { paragraphId: ids[SIZE - 5]!, offset: 4 };
    select(surface, FIRST, FIRST + 1, reversed);
    const preview = orderReads(surface, () => previewTextDrop(host, target, false));
    expect(preview.value.reason).toBeNull();
    expect(preview.reads).toBeLessThanOrEqual(2);
    const original = surface.session.bodyText();
    const moved = orderReads(surface, () => moveSelectedText(host, target, false));
    expect(moved.value).toEqual({ ok: true, outcome: 'moved' });
    expect(moved.reads).toBeLessThanOrEqual(LIMIT);
    const after = surface.session.bodyText();
    // The text from offset 2 of FIRST to offset 3 of the next paragraph, at offset 4 of the target.
    const lines = original.split('\n');
    const offsetOf = (line: number, offset: number) =>
      lines.slice(0, line).reduce((sum, text) => sum + text.length + 1, 0) + offset;
    const [start, end, at] = [offsetOf(FIRST, 2), offsetOf(FIRST + 1, 3), offsetOf(SIZE - 5, 4)];
    expect(after).toBe(
      original.slice(0, start) +
        original.slice(end, at) +
        original.slice(start, end) +
        original.slice(at)
    );
    expectReopens(surface);
    surface.undo();
    expect(surface.session.bodyText()).toBe(original);
    surface.redo();
    expect(surface.session.bodyText()).toBe(after);
  });
});

test('a pointer drag on a late page reads no more of the order than its copy', async () => {
  const { surface, container } = mount(docx(body()));
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  stubRect(pages, { left: 100, top: 50, bottom: 10_000_000 });
  const ids = surface.session.paragraphIds();
  const hitAt = (x: number, y: number) => {
    const { clientX, clientY } = clientOf(x, y);
    return surface.pointAt(clientX, clientY)?.hit;
  };
  const at = (x: number, y: number) => hitAt(x, y)?.position;
  // The first line of the paragraph SIZE - 20, found by its page-content y.
  let y = 0;
  for (let step = 8192; step >= 1; step /= 2) {
    while (y + step < 1_000_000) {
      const id = at(2, y + step)?.paragraphId;
      if (id === undefined || ids.indexOf(id) > SIZE - 20) break;
      y += step;
    }
  }
  const id = at(2, y)!.paragraphId;
  const index = ids.indexOf(id);
  expect(index).toBeGreaterThan(SIZE - 30);
  // A press takes a drag only on the glyphs, so move up from the gap below the line.
  const minY = y - 100;
  while (y > minY && !(hitAt(30, y)?.onGlyphs && at(30, y)?.paragraphId === id)) y -= 1;
  expect(y, 'glyph on the last line').toBeGreaterThan(minY);
  surface.setSelection({
    anchor: { paragraphId: id, offset: 0 },
    head: { paragraphId: id, offset: 10 },
  });
  const xAt = (offset: number) => {
    for (let x = 0; x < 500; x += 0.5) {
      const point = at(x, y);
      if (point?.paragraphId === id && point.offset === offset) return x;
    }
    throw new Error('No glyph at offset ' + offset);
  };
  const x = xAt(4);
  const original = surface.session.bodyText();
  const dropX = xAt(20);

  const fakeMounted = { surface, container, pages };
  expect(orderReads(surface, () => press(fakeMounted, x, y).defaultPrevented)).toEqual({
    value: true,
    reads: 0,
  });
  expect(orderReads(surface, () => move(x + 10, y)).reads).toBe(0);
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(orderReads(surface, () => move(dropX, y)).reads).toBe(0);
  expect(orderReads(surface, () => release(dropX, y)).reads).toBeLessThanOrEqual(LIMIT);
  const after = surface.session.bodyText();
  const text = textOf(index);
  // The first ten characters land at offset 20 of the same paragraph.
  expect(after.split('\n')[index]).toBe(text.slice(10, 20) + text.slice(0, 10) + text.slice(20));
  expectReopens(surface);
  surface.undo();
  expect(surface.session.bodyText()).toBe(original);
  surface.redo();
  expect(surface.session.bodyText()).toBe(after);
});
