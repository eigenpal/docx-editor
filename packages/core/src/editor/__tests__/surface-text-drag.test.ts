// The pointer gesture that drags selected text (`surface-text-drag.ts`).

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { isCopyDrag } from '../surface-text-drag.ts';
import {
  clientOf,
  mount,
  move,
  offsets,
  paragraph,
  pointer,
  press,
  release,
  type Mounted,
} from './surface-pointer-harness.ts';

const mounted: Mounted[] = [];
afterEach(() => {
  for (const m of mounted.splice(0)) {
    m.surface.destroy();
    m.container.remove();
  }
  document.getSelection()?.removeAllRanges();
});

function open(body: string, options?: Parameters<typeof mount>[1]): Mounted {
  const m = mount(body, options);
  mounted.push(m);
  return m;
}

/** The page-content x of the first point whose caret offset reaches `offset` on line `y`. */
function xOf(m: Mounted, offset: number, y = 5): number {
  for (let x = 0; x < 600; x += 0.5) {
    const { clientX, clientY } = clientOf(x, y);
    const hit = m.surface.pointAt(clientX, clientY);
    if (hit && hit.hit.position.offset >= offset) return x;
  }
  throw new Error(`no x for offset ${offset}`);
}

/** A page-content y on the first line of paragraph `index`. */
function yOf(m: Mounted, index: number): number {
  const id = m.surface.session.paragraphIds()[index];
  for (let y = 0; y < 400; y += 1) {
    const { clientX, clientY } = clientOf(2, y);
    if (m.surface.pointAt(clientX, clientY)?.hit.position.paragraphId === id) return y + 2;
  }
  throw new Error(`no y for paragraph ${index}`);
}

const frame = () => new Promise((resolve) => setTimeout(resolve, 50));
const dropCaret = (m: Mounted) =>
  m.container.ownerDocument.querySelector<HTMLElement>('[data-docx-drop-caret]');
const rejection = (m: Mounted) =>
  m.container.ownerDocument.querySelector<HTMLElement>('[data-docx-drop-rejection]');

function selectFirst(m: Mounted, from: number, to: number) {
  const id = m.surface.session.paragraphIds()[0]!;
  m.surface.setSelection({
    anchor: { paragraphId: id, offset: from },
    head: { paragraphId: id, offset: to },
  });
}

describe('dragging selected text', () => {
  test('a drag moves the selection to the drop point as one undo step', async () => {
    const m = open(paragraph('alpha beta gamma'));
    selectFirst(m, 0, 6);
    const inside = xOf(m, 2);
    const drop = xOf(m, 16) + 2;
    const down = press(m, inside, 5);
    expect(down.defaultPrevented).toBe(true);
    move(inside + 10, 5);
    expect(m.pages.dataset.docxTextDrag).toBe('move');
    // The drop caret paints on the next animation frame.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(m.container.ownerDocument.querySelector('[data-docx-drop-caret]')).not.toBeNull();
    move(drop, 5);
    release(drop, 5);
    expect(m.surface.session.bodyText()).toBe('beta gammaalpha ');
    expect(m.surface.selectedText()).toBe('alpha ');
    expect(m.pages.dataset.docxTextDrag).toBeUndefined();
    m.surface.undo();
    expect(m.surface.session.bodyText()).toBe('alpha beta gamma');
  });

  test('the copy modifier at the release copies instead', () => {
    const m = open(paragraph('alpha beta'));
    selectFirst(m, 0, 5);
    const inside = xOf(m, 2);
    const drop = xOf(m, 10) + 2;
    press(m, inside, 5);
    move(drop, 5);
    document.dispatchEvent(pointer('pointerup', drop, 5, { altKey: true }));
    expect(m.surface.session.bodyText()).toBe('alpha beta alpha');
  });

  test('a release without a drag places the caret at the press', () => {
    const m = open(paragraph('alpha beta gamma'));
    selectFirst(m, 0, 10);
    const inside = xOf(m, 3);
    press(m, inside, 5);
    move(inside + 2, 5);
    release(inside + 2, 5);
    expect(offsets(m.surface)).toEqual([3, 3]);
    expect(m.surface.session.bodyText()).toBe('alpha beta gamma');
  });

  test('a double click inside the selection selects a word', () => {
    const m = open(paragraph('alpha beta gamma'));
    selectFirst(m, 0, 16);
    const inside = xOf(m, 8);
    press(m, inside, 5);
    release(inside, 5);
    press(m, inside, 5);
    release(inside, 5);
    expect(m.surface.selectedText().trim()).toBe('beta');
  });

  test('Escape cancels the drag and keeps the selection', () => {
    const m = open(paragraph('alpha beta gamma'));
    selectFirst(m, 0, 6);
    const inside = xOf(m, 2);
    press(m, inside, 5);
    move(inside + 40, 5);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    release(inside + 40, 5);
    expect(m.surface.session.bodyText()).toBe('alpha beta gamma');
    expect(offsets(m.surface)).toEqual([0, 6]);
    expect(m.container.ownerDocument.querySelector('[data-docx-drop-caret]')).toBeNull();
  });

  test('a press outside the selection starts a new selection', () => {
    const m = open(paragraph('alpha beta gamma'));
    selectFirst(m, 0, 5);
    const outside = xOf(m, 11);
    press(m, outside, 5);
    move(xOf(m, 16) + 2, 5);
    release(xOf(m, 16) + 2, 5);
    expect(offsets(m.surface)).toEqual([11, 16]);
    expect(m.surface.session.bodyText()).toBe('alpha beta gamma');
  });

  test('a press at the selection edge or beside the line starts a new selection', () => {
    const m = open(paragraph('alpha beta gamma'));
    selectFirst(m, 0, 5);
    const edge = xOf(m, 5);
    press(m, edge, 5);
    move(xOf(m, 10), 5);
    release(xOf(m, 10), 5);
    expect(m.surface.session.bodyText()).toBe('alpha beta gamma');
    expect(offsets(m.surface)).toEqual([5, 10]);
    selectFirst(m, 0, 16);
    const beside = xOf(m, 16) + 60;
    press(m, beside, 5);
    move(xOf(m, 6), 5);
    release(xOf(m, 6), 5);
    expect(m.surface.session.bodyText()).toBe('alpha beta gamma');
  });

  test('viewing mode never starts a drag', () => {
    const m = open(paragraph('alpha beta gamma'));
    m.surface.setEditingMode('view');
    selectFirst(m, 0, 6);
    const inside = xOf(m, 2);
    press(m, inside, 5);
    move(xOf(m, 16) + 2, 5);
    release(xOf(m, 16) + 2, 5);
    expect(m.surface.session.bodyText()).toBe('alpha beta gamma');
    expect(m.pages.dataset.docxTextDrag).toBeUndefined();
  });

  test('Option copies on Apple platforms; Alt or Control copies elsewhere', () => {
    expect(isCopyDrag({ altKey: true, ctrlKey: false }, true)).toBe(true);
    expect(isCopyDrag({ altKey: false, ctrlKey: true }, true)).toBe(false);
    expect(isCopyDrag({ altKey: false, ctrlKey: true }, false)).toBe(true);
    expect(isCopyDrag({ altKey: false, ctrlKey: false }, false)).toBe(false);
  });

  test('the drop caret of whole paragraphs paints where they land', async () => {
    const m = open(paragraph('one') + paragraph('two') + paragraph('three'));
    const ids = m.surface.session.paragraphIds();
    m.surface.setSelection({
      anchor: { paragraphId: ids[0]!, offset: 0 },
      head: { paragraphId: ids[0]!, offset: 3 },
    });
    const inside = xOf(m, 1);
    press(m, inside, 5);
    // The start of "three", where a whole paragraph lands.
    move(1, yOf(m, 2));
    await frame();
    const start = dropCaret(m)!.style.top;
    // The end of "two" lands there too, so the caret paints at the start of "three".
    move(300, yOf(m, 1));
    await frame();
    expect(dropCaret(m)!.style.top).toBe(start);
    release(300, yOf(m, 1));
    expect(m.surface.session.bodyText()).toBe('two\none\nthree');
  });

  test('a point without an editable target shows the refused cursor until the drag returns', async () => {
    const notices: string[] = [];
    const m = open(paragraph('alpha beta gamma'), {
      onInputRefusal: (reason) => notices.push(reason),
    });
    selectFirst(m, 0, 6);
    press(m, xOf(m, 2), 5);
    move(-100, -100);
    await frame();
    expect(rejection(m)?.textContent).toBe('Drop onto editable text.');
    expect(m.pages.dataset.docxTextDrag).toBe('refused');
    move(xOf(m, 16), 5);
    await frame();
    expect(m.pages.dataset.docxTextDrag).toBe('move');
    expect(notices).toEqual([]);
    move(-100, -100);
    release(-100, -100);
    expect(notices).toEqual(['the drop target is not editable']);
    expect(m.surface.session.bodyText()).toBe('alpha beta gamma');
  });

  test('a point where the drop refuses shows the refusal during the drag', async () => {
    const locked =
      '<w:sdt><w:sdtPr><w:lock w:val="sdtContentLocked"/></w:sdtPr><w:sdtContent>' +
      paragraph('locked text') +
      '</w:sdtContent></w:sdt>';
    const m = open(paragraph('free words') + locked);
    selectFirst(m, 0, 5);
    const inside = xOf(m, 2);
    press(m, inside, 5);
    move(20, yOf(m, 1));
    await frame();
    expect(m.pages.dataset.docxTextDrag).toBe('refused');
    expect(dropCaret(m)?.isConnected ?? false).toBe(false);
    expect(rejection(m)?.textContent).toBe('Text cannot be dropped in locked content.');
    // Back over free text, the drop caret returns.
    move(xOf(m, 10) + 2, 5);
    await frame();
    expect(m.pages.dataset.docxTextDrag).toBe('move');
    expect(dropCaret(m)?.isConnected).toBe(true);
    expect(rejection(m)?.isConnected ?? false).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
});
