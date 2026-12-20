import { expect, spyOn, test } from 'bun:test';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { semanticSelectionFromDom } from '../../packages/core/src/editor/dom-selection.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import { checked } from './action-evidence.ts';
import {
  monitorPages,
  otherPageAdvisory,
  pageFixture,
  TEXT,
  type PageBudget,
} from './action-gesture-pages.ts';
import { handlerWitness } from './action-handler-witness.ts';

// The fixture is eight one-line w:p (CT_P, §17.3.1.22) per page, each with the
// w:t (CT_Text, §17.3.3.31) "abcdefgh". The expected offsets and text come from
// this fixture, not from the hit test.
const PX_PER_PT = 96 / 72;
const LAYER = { left: 100, top: 50 };
const POINTER = 'handler:surface-pointer.ts:';
const DOWN = POINTER + 'onPointerDown';
const MOVE = POINTER + 'onPointerMove';
const UP = POINTER + 'onPointerUp';
const SELECTION = 'handler:surface-selection-sync.ts:onSelectionChange';

// These limits pin the maximum for one page. Other pages can have fewer
// reads. The advisory sums actual reads outside the target page.
const LIMITS = {
  edit: { press: [23, 8], move: [23, 8], release: [6, 1], change: [10, 3] },
  view: { press: [16, 5], move: [17, 5], release: [5, 1], change: [8, 2] },
} as const;

async function verifyPointer(pageCount: number, mode: 'edit' | 'view') {
  const size = pageCount * 8;
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: pageFixture(size), mode, fonts: [] });
  const witness = handlerWitness(mode + ' pointer');
  const advisory = otherPageAdvisory(mode + ' pointer', pageCount);
  const surface = editor.surface!;
  const root = container.querySelector<HTMLElement>('.docx-pages')!;
  // The test DOM computes no layout. Supply the one rectangle that the pointer controller reads.
  Object.defineProperty(root, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ ...LAYER, x: LAYER.left, y: LAYER.top, right: 1100, bottom: 1050 }),
  });
  witness.capture(root, 'setPointerCapture');
  witness.capture(root, 'releasePointerCapture');
  witness.capture(document, 'getSelection');
  // The selection owner check. A rejected selection change returns after it.
  witness.capture(root, 'contains');
  const layout = surface.layout();
  const order = documentOrder(layout);
  const model = storyParagraphOrder(surface.session, { kind: 'body' });
  const ids = surface.session.paragraphIds();
  const pages = layout.pages;
  const watch = monitorPages('pointer', pages, order, model);
  // The last page, so that every earlier page is another page.
  const target = pageCount - 1;
  const page = pages[target]!;
  const id = (index: number) => ids[target * 8 + index]!;
  const at = (index: number, offset: number) => ({ paragraphId: id(index), offset });
  const row = (index: number) => {
    const fragment = page.fragments[index]!;
    // Input geometry only. The fixture fixes which paragraph each row holds.
    expect(fragment.kind === 'paragraph' && fragment.paragraphId).toBe(id(index));
    return page.contentBox.y + fragment.box.y + fragment.box.height / 2;
  };
  const START = page.contentBox.x + 1;
  // Far past the end of the eight glyphs on the line.
  const END = page.contentBox.x + 400;
  function pointer(type: string, x: number, index: number, init: PointerEventInit = {}) {
    const event = new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId: 1,
      pointerType: 'mouse',
      clientX: LAYER.left + x * PX_PER_PT,
      clientY: LAYER.top + row(index) * PX_PER_PT,
      ...init,
    });
    witness.capture(event, 'preventDefault');
    return event;
  }
  const limit = ([targetReads, perOtherPage]: readonly [number, number]): PageBudget => ({
    targetPage: target,
    targetReads,
    perOtherPage,
  });
  // A press or a move can reach four full walks and four binary searches
  // of page tops. Extra visits can stay below the per-page maximum.
  const maxOtherReads = 4 * (pageCount - 1 + Math.ceil(Math.log2(pageCount)));
  const press: PageBudget = {
    ...limit(LIMITS[mode].press),
    maxOtherReads,
    // In editing mode, a press ranks the selection endpoints and the pressed
    // position in the paragraph order (editor/surface-text-drag.ts). Each rank
    // scans the order up to the paragraph. On the last page, nine ranks can
    // read up to nine times the order. The limit pins the observed seven.
    ...(mode === 'edit' ? { displayIds: 7 * size } : {}),
  };
  const move: PageBudget = { ...limit(LIMITS[mode].move), maxOtherReads };
  // Release and selection change can read every other page up to the per-page limit.
  const everyPage = (pair: readonly [number, number]): PageBudget => ({
    ...limit(pair),
    maxOtherReads: (pageCount - 1) * pair[1],
  });
  const release = everyPage(LIMITS[mode].release);
  const kinds = new Map<PageBudget, string>([
    [press, 'press'],
    [move, 'move'],
    [release, 'release'],
  ]);
  function act(label: string, budget: PageBudget, run: () => boolean, handlers: string[]) {
    const { result, otherReads } = watch.measure(mode + ' ' + label, budget, run);
    // A replacement array would silently bypass its counter.
    expect(surface.layout()).toBe(layout);
    expect(layout.pages).toBe(pages);
    expect(documentOrder(layout)).toBe(order);
    expect(storyParagraphOrder(surface.session, { kind: 'body' })).toBe(model);
    witness.expect(label, handlers);
    advisory.add(kinds.get(budget) ?? label, otherReads, budget.maxOtherReads);
    return result;
  }
  // The test DOM tracks pointer capture. A press captures pointer 1,
  // and a release or pointercancel must release it.
  const down = (label: string, x: number, index: number, init?: PointerEventInit) => {
    const result = act(
      label,
      press,
      () => root.dispatchEvent(pointer('pointerdown', x, index, init)),
      [DOWN]
    );
    expect(root.hasPointerCapture(1), mode + ' ' + label + ' captures the pointer').toBe(true);
    return result;
  };
  const up = (label: string, x: number, index: number, type = 'pointerup') => {
    const result = act(label, release, () => document.dispatchEvent(pointer(type, x, index)), [UP]);
    expect(root.hasPointerCapture(1), mode + ' ' + label + ' releases the pointer').toBe(false);
    return result;
  };
  const selection = () => surface.state().selection;
  const native = () => semanticSelectionFromDom(root, document.getSelection());
  const body = surface.session.bodyText();
  expect(body).toBe(Array(size).fill(TEXT).join('\n'));

  try {
    editor.focus();
    witness.expect('focus', []);
    // A primary press places a caret at the line start. Release keeps it.
    expect(down('press', START, 2)).toBe(false);
    expect(selection()).toEqual({ anchor: at(2, 0), head: at(2, 0) });
    expect(up('release', START, 2)).toBe(true);
    expect(native()).toEqual(selection());
    witness.expect('read native selection', []);

    // A drag from the start of row 2 to past the end of row 4 selects three whole lines.
    down('drag press', START, 2);
    expect(
      act('drag move', move, () => document.dispatchEvent(pointer('pointermove', END, 4)), [MOVE])
    ).toBe(false);
    // Rejected: another pointer cannot move this gesture.
    expect(
      act(
        'other pointer',
        move,
        () => document.dispatchEvent(pointer('pointermove', START, 1, { pointerId: 2 })),
        []
      )
    ).toBe(true);
    up('drag release', END, 4);
    expect(selection()).toEqual({ anchor: at(2, 0), head: at(4, 8) });
    expect(native()).toEqual(selection());
    witness.expect('read drag selection', []);
    // The text of a range finds both endpoints in the paragraph order
    // (editor/surface-selection-ops.ts). Each search scans the order.
    const read: PageBudget = {
      ...everyPage([5, 5]),
      displayIds: 2 * size,
    };
    const { result: text, otherReads } = watch.measure(mode + ' selected text', read, () =>
      editor.query({ type: 'selectedText' })
    );
    expect(text).toBe([TEXT, TEXT, TEXT].join('\n'));
    advisory.add('selected text', otherReads, read.maxOtherReads);

    // Cancelled: pointercancel ends the gesture. A later move changes nothing.
    down('cancel press', END, 5);
    expect(selection()).toEqual({ anchor: at(5, 8), head: at(5, 8) });
    up('cancel', END, 6, 'pointercancel');
    expect(
      act(
        'move after cancel',
        move,
        () => document.dispatchEvent(pointer('pointermove', END, 7)),
        []
      )
    ).toBe(true);
    expect(selection()).toEqual({ anchor: at(5, 8), head: at(5, 8) });

    // Shift extends from the existing anchor. A second press within the multi-click
    // interval selects the word, which is the whole w:t.
    down('shift press', START, 3, { shiftKey: true });
    up('shift release', START, 3);
    expect(selection()).toEqual({ anchor: at(5, 8), head: at(3, 0) });
    // The test runner can pause longer than the double-click interval.
    // Give only this synchronous pair a fixed interval and restore the clock
    // before checking native selection or dispatching other events.
    const first = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(first);
    try {
      down('word press 1', START + 20, 1);
      up('word release 1', START + 20, 1);
      clock.mockReturnValue(first + 100);
      down('word press 2', START + 20, 1);
      up('word release 2', START + 20, 1);
    } finally {
      clock.mockRestore();
    }
    expect(selection()).toEqual({ anchor: at(1, 0), head: at(1, 8) });
    expect(native()).toEqual(selection());
    witness.expect('read word selection', []);

    // Rejected: a secondary press inside the selection keeps the selection.
    // This press calls no captured method. The kept selection is the result check.
    act(
      'secondary press',
      press,
      () => root.dispatchEvent(pointer('pointerdown', START + 20, 1, { button: 2 })),
      []
    );
    expect(selection()).toEqual({ anchor: at(1, 0), head: at(1, 8) });
    expect(root.hasPointerCapture(1)).toBe(false);

    // The browser reports a selection in painted text. The model adopts its offsets.
    const span = [...root.querySelectorAll<HTMLElement>('[data-paragraph-id][data-start]')].find(
      (element) => element.dataset.paragraphId === id(6)
    )!;
    expect(span.textContent).toBe(TEXT);
    const textNode = span.firstChild!;
    // The surface ignores the echo of its own selection write until a later microtask.
    await Promise.resolve();
    act(
      'selection change',
      everyPage(LIMITS[mode].change),
      () => {
        root.dispatchEvent(new Event('selectstart', { bubbles: true }));
        document.getSelection()!.setBaseAndExtent(textNode, 2, textNode, 5);
        // The test DOM fires selectionchange during setBaseAndExtent. A browser queues it.
        document.dispatchEvent(new Event('selectionchange'));
        return true;
      },
      [SELECTION]
    );
    expect(selection()).toEqual({ anchor: at(6, 2), head: at(6, 5) });
    expect(editor.query({ type: 'selectedText' })).toBe(TEXT.slice(2, 5));

    // Rejected: a selection outside the pages does not move the model.
    const outside = document.body.appendChild(document.createElement('p'));
    outside.textContent = 'outside';
    // Wait past the echo window of the adopted selection, so that the handler
    // reaches its owner check instead of returning as an echo.
    await new Promise((resolve) => setTimeout(resolve, 0));
    witness.expect('echo window', []);
    try {
      act(
        'outside selection',
        { targetPage: target },
        () => {
          document.getSelection()!.setBaseAndExtent(outside.firstChild!, 1, outside.firstChild!, 3);
          document.dispatchEvent(new Event('selectionchange'));
          return true;
        },
        [SELECTION]
      );
      expect(selection()).toEqual({ anchor: at(6, 2), head: at(6, 5) });
    } finally {
      outside.remove();
    }

    // The first edit after a pointer caret changes only the pressed paragraph.
    down('edit press', END, 0);
    up('edit release', END, 0);
    expect(selection()).toEqual({ anchor: at(0, 8), head: at(0, 8) });
    expect(surface.session.bodyText()).toBe(body);
    const inserted = editor.exec({ type: 'insertText', text: 'Z' });
    if (mode === 'view') {
      // Rejected: the viewing mode refuses the edit and keeps the document.
      expect(inserted.ok && inserted.changed).toBe(false);
      expect(surface.session.bodyText()).toBe(body);
      const undo = editor.exec({ type: 'undo' });
      expect(undo.ok && undo.changed).toBe(false);
      expect(surface.session.bodyText()).toBe(body);
    } else {
      expect(inserted).toMatchObject({ ok: true, changed: true });
      const lines = body.split('\n');
      lines[target * 8] = TEXT + 'Z';
      expect(surface.session.bodyText()).toBe(lines.join('\n'));
      expect(editor.exec({ type: 'undo' }).ok).toBe(true);
      expect(surface.session.bodyText()).toBe(body);
    }
    witness.expect('edit', []);
    witness.done();
    advisory.report();
    // Each check gets one frozen capture from a step that expected its handler.
    const suffix = mode === 'view' ? 'view' : String(pageCount);
    checked(
      'pointer-down-' + suffix,
      [DOWN, 'command:insertText', 'command:undo'],
      witness.proof(DOWN)
    );
    checked('pointer-move-' + suffix, [MOVE, 'query:selectedText'], witness.proof(MOVE));
    checked('pointer-up-' + suffix, [UP], witness.proof(UP));
    checked('selection-change-' + suffix, [SELECTION], witness.proof(SELECTION));
  } finally {
    watch.close();
    witness.restore();
    editor.destroy();
    container.remove();
  }
}

test('pointer selection read limits on 2 pages', () => verifyPointer(2, 'edit'));

// Separate a full sweep from the smaller set of binary search probes.
test('pointer selection read limits on 8 pages', () => verifyPointer(8, 'edit'));

// Viewing mode keeps pointer selection and refuses edits. The page and
// order limits are the same as in editing mode or lower.
test('pointer selection read limits in viewing mode', () => verifyPointer(2, 'view'));

// The large fixture checks the same limits. It is too slow for every
// check:reads run, so its name does not match the 'read limits' filter.
test('pointer selection page scans on 128 pages', () => verifyPointer(128, 'edit'));
