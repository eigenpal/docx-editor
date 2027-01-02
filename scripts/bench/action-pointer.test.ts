import { expect, spyOn, test } from 'bun:test';
import { createDocxEditor } from '../../packages/core/src/editor/docx-editor.ts';
import { semanticSelectionFromDom } from '../../packages/core/src/editor/dom-selection.ts';
import { storyParagraphOrder } from '../../packages/core/src/editor/surface-scope.ts';
import { documentOrder } from '../../packages/core/src/layout/document-order.ts';
import * as tableSearch from '../../packages/core/src/layout/semantic-table-interaction.ts';
import { paragraph } from '../../packages/core/src/editor/__tests__/paginated-surface-fixtures.ts';
import { FIELD_BUDGET, mountFieldBox, PAGE_COUNT } from './action-context-menu.ts';
import { checked, editorFrames } from './action-evidence.ts';
import {
  monitorPages,
  otherPageAdvisory,
  pageFixture,
  TEXT,
  type PageBudget,
} from './action-gesture-pages.ts';
import { handlerWitness, readHandler } from './action-handler-witness.ts';

// The fixture is eight one-line w:p (CT_P, §17.3.1.22) per page, each with the
// w:t (CT_Text, §17.3.3.31) "abcdefgh". The expected offsets and text come from
// this fixture, not from the hit test.
const PX_PER_PT = 96 / 72;
const LAYER = { left: 100, top: 50 };
const POINTER = 'handler:surface-pointer.ts:';
const DOWN = POINTER + 'onPointerDown';
const MOVE = POINTER + 'onPointerMove';
const TABLE_MOVE = 'handler:surface-table-select-handle.ts:onPointerMove';
const DIVIDER_FILE = 'surface-table-interaction.ts';
const DIVIDER = 'handler:' + DIVIDER_FILE + ':onPointerMove';
const DIVIDER_DOCUMENT = 'handler:' + DIVIDER_FILE + ':onDocumentPointerMove';
const HANDLE = '.docx-table-select-handle';
const UP = POINTER + 'onPointerUp';
const MENU = POINTER + 'onContextMenu';
const SELECTION = 'handler:surface-selection-sync.ts:onSelectionChange';

// These limits pin the maximum for one page. Other pages can have fewer
// reads. The advisory sums actual reads outside the target page.
const LIMITS = {
  edit: { press: [19, 5], move: [21, 5], release: [5, 0], change: [8, 1] },
  view: { press: [16, 3], move: [17, 3], release: [5, 0], change: [8, 1] },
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
  witness.capture(root, 'getBoundingClientRect');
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
  // A press or a move can reach one full walk and four binary searches of page
  // tops. Extra visits can stay below the per-page maximum. Viewing mode checks
  // two pages and permits fewer reads outside the target.
  const maxOtherReads =
    mode === 'view'
      ? LIMITS.view.move[1] * (pageCount - 1)
      : pageCount - 1 + 4 * Math.ceil(Math.log2(pageCount));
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
  // The totals for release, selected text, and selection change sum the per-page
  // limits. Only an editing press or move on 8 or 128 pages has a tighter total
  // on the text fixture. On two pages only one page lies outside the target.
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
  const doubleClick = (label: string, x: number, index: number) => {
    // The test runner can pause longer than the double-click interval.
    // Give each synchronous pair a fixed interval and restore the clock
    // before checking native selection or dispatching other events.
    const first = Date.now();
    const clock = spyOn(Date, 'now').mockReturnValue(first);
    try {
      down(label + ' press 1', x, index);
      up(label + ' release 1', x, index);
      clock.mockReturnValue(first + 100);
      down(label + ' press 2', x, index);
      up(label + ' release 2', x, index);
    } finally {
      clock.mockRestore();
    }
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
      act('drag move', move, () => document.dispatchEvent(pointer('pointermove', END, 4)), [
        MOVE,
        TABLE_MOVE,
      ])
    ).toBe(false);
    expect(container.querySelector(HANDLE)).toBeNull();
    // Rejected: another pointer cannot move this gesture.
    expect(
      act(
        'other pointer',
        move,
        () => document.dispatchEvent(pointer('pointermove', START, 1, { pointerId: 2 })),
        [TABLE_MOVE]
      )
    ).toBe(true);
    up('drag release', END, 4);
    expect(selection()).toEqual({ anchor: at(2, 0), head: at(4, 8) });
    expect(native()).toEqual(selection());
    witness.expect('read drag selection', []);
    // The text of a range finds both endpoints in the paragraph order
    // (editor/surface-selection-ops.ts). Each search scans the order. One pass over
    // the pages finds the lines of the middle paragraph (layout/paragraph-lines.ts).
    // One more pass finds merged paragraphs (layout/line-segments.ts).
    const read: PageBudget = {
      ...everyPage([2, 2]),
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
      act('move after cancel', move, () => document.dispatchEvent(pointer('pointermove', END, 7)), [
        TABLE_MOVE,
      ])
    ).toBe(true);
    expect(selection()).toEqual({ anchor: at(5, 8), head: at(5, 8) });

    expect(container.querySelector(HANDLE)).toBeNull();
    // Shift extends from the existing anchor. A second press within the multi-click
    // interval selects the word, which is the whole w:t.
    down('shift press', START, 3, { shiftKey: true });
    up('shift release', START, 3);
    expect(selection()).toEqual({ anchor: at(5, 8), head: at(3, 0) });
    doubleClick('word', START + 20, 1);
    expect(selection()).toEqual({ anchor: at(1, 0), head: at(1, 8) });
    expect(native()).toEqual(selection());
    witness.expect('read word selection', []);

    // Rejected: a secondary press inside the selection keeps the selection.
    // The handler reads the rectangle but never takes pointer capture.
    act(
      'secondary press',
      press,
      () => root.dispatchEvent(pointer('pointerdown', START + 20, 1, { button: 2 })),
      [DOWN]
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

    // A double-click past the last glyph leaves a caret. Typing appends to the word.
    doubleClick('beside text', END, 0);
    expect(selection()).toEqual({ anchor: at(0, 8), head: at(0, 8) });
    expect(native()).toEqual(selection());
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
    checked('table-hover-text-' + suffix, [TABLE_MOVE], witness.proof(TABLE_MOVE));
    checked('pointer-up-' + suffix, [UP], witness.proof(UP));
    checked('selection-change-' + suffix, [SELECTION], witness.proof(SELECTION));
  } finally {
    watch.close();
    witness.restore();
    editor.destroy();
    container.remove();
  }
}

test('table hover read limits keep the caret in the preceding paragraph', () => {
  // Each w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) has a single w:tr (CT_Row,
  // §17.4.78) with one w:tc (CT_Tc, §17.4.65). Only the pointer enters a table.
  const table = (text: string) =>
    '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>' +
    paragraph(text) +
    '</w:tc></w:tr></w:tbl>';
  // Put the caret in the only paragraph before both tables on the last page.
  const targetPage = 7;
  const bytes = pageFixture(targetPage * 8 + 1, table('A') + paragraph('gap') + table('B'));
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, document: bytes, mode: 'edit', fonts: [] });
  const witness = handlerWitness('table hover');
  const advisory = otherPageAdvisory('table hover', targetPage + 1);
  let destroyed = false;
  let close: (() => void) | undefined;
  try {
    const surface = editor.surface!;
    const root = container.querySelector<HTMLElement>('.docx-pages')!;
    const first = { paragraphId: surface.session.paragraphIds()[targetPage * 8]!, offset: 2 };
    const selection = { anchor: first, head: first };
    surface.setSelection(selection);
    expect(container.querySelector(HANDLE)).toBeNull();
    const layout = surface.layout();
    const pages = layout.pages;
    expect(pages).toHaveLength(targetPage + 1);
    const page = pages[targetPage]!;
    const text = page.fragments[0]!;
    expect(text.kind === 'paragraph' && text.paragraphId).toBe(first.paragraphId);
    const tables = page.fragments.filter((f) => f.kind === 'table');
    expect(tables).toHaveLength(2);
    const order = documentOrder(layout);
    const model = storyParagraphOrder(surface.session, { kind: 'body' });
    const watch = monitorPages('pointer', pages, order, model);
    close = watch.close;
    witness.capture(root, 'getBoundingClientRect');
    const measure = (label: string, budget: PageBudget, run: () => void) => {
      const { otherReads } = watch.measure('table hover ' + label, budget, run);
      expect(surface.layout()).toBe(layout);
      expect(layout.pages).toBe(pages);
      expect(documentOrder(layout)).toBe(order);
      expect(storyParagraphOrder(surface.session, { kind: 'body' })).toBe(model);
      expect(surface.state().selection).toEqual(selection);
      advisory.add(label, otherReads, budget.maxOtherReads);
    };
    // The first hit builds the table index. Later moves do three page searches.
    const limits = {
      enter: { targetPage, targetReads: 10, perOtherPage: 4, maxOtherReads: 16 },
      switch: { targetPage, targetReads: 9, perOtherPage: 3, maxOtherReads: 9 },
      leave: { targetPage, targetReads: 8, perOtherPage: 3, maxOtherReads: 9 },
    };
    const move = (label: keyof typeof limits, fragment: typeof text) => {
      // In the test DOM, the unstyled rectangle starts at (0, 0).
      measure(label, limits[label], () =>
        root.dispatchEvent(
          new PointerEvent('pointermove', {
            bubbles: true,
            pointerId: 1,
            pointerType: 'mouse',
            // A held button keeps the resize guide idle, so only the handles are counted.
            buttons: 1,
            clientX: (page.contentBox.x + fragment.box.x + 10) * PX_PER_PT,
            clientY: (page.contentBox.y + fragment.box.y + 5) * PX_PER_PT,
          })
        )
      );
      witness.expect(label, [TABLE_MOVE]);
    };
    for (const [i, fragment] of tables.entries()) {
      move(i === 0 ? 'enter' : 'switch', fragment);
      const handles = container.querySelectorAll<HTMLElement>(HANDLE);
      expect(handles).toHaveLength(1);
      expect(handles[0]!.dataset.tableId).toBe(fragment.tableId);
    }
    // Run the real hide callback without waiting for wall time.
    const host = root.ownerDocument.defaultView!;
    const now = spyOn(Date, 'now').mockReturnValue(Date.now());
    const timer = spyOn(host, 'setTimeout');
    const clear = spyOn(host, 'clearTimeout');
    const leave = () => {
      const i = timer.mock.calls.length;
      move('leave', text);
      expect(container.querySelector<HTMLElement>(HANDLE)?.dataset.tableId).toBe(
        tables[1]!.tableId
      );
      expect(
        timer.mock.calls,
        'leaving the table must schedule one handle hide timer'
      ).toHaveLength(i + 1);
      const [hide, delay] = timer.mock.calls[i]!;
      expect(delay).toBe(120);
      if (typeof hide !== 'function') throw new Error('Expected the table handle hide timer');
      const scheduled = timer.mock.results[i]!;
      if (scheduled.type !== 'return') throw new Error('Expected the hide timer handle');
      return { handle: scheduled.value, hide };
    };
    try {
      // Re-entry cancels the queued hide. The next exit starts a fresh delay.
      const cancelled = leave();
      move('switch', tables[1]!);
      expect(
        clear.mock.calls.some(([id]) => id === cancelled.handle),
        're-entry clears the hide timer'
      ).toBe(true);
      const active = leave();
      host.clearTimeout(active.handle);
      measure('hide', {}, () => active.hide());
      expect(container.querySelector(HANDLE)).toBeNull();

      // Disposal also clears a pending hide.
      move('switch', tables[1]!);
      const pending = leave();
      witness.done();
      close();
      witness.restore();
      editor.destroy();
      destroyed = true;
      expect(
        clear.mock.calls.some(([id]) => id === pending.handle),
        'destroy clears the hide timer'
      ).toBe(true);
    } finally {
      clear.mockRestore();
      timer.mockRestore();
      now.mockRestore();
    }
    advisory.report();
    checked('table-hover-cells', [TABLE_MOVE], witness.proof(TABLE_MOVE));
  } finally {
    if (!destroyed) {
      close?.();
      witness.restore();
      editor.destroy();
    }
    container.remove();
  }
});

// A w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) with two w:gridCol (CT_TblGridCol, §17.4.16)
// has one inner column divider.
for (const rows of [3, 60]) {
  test(`table divider read limits allow one search for each move with ${rows} rows`, () => {
    const cell = '<w:tc>' + paragraph('cell') + '</w:tc>';
    const table =
      '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
      ('<w:tr>' + cell + cell + '</w:tr>').repeat(rows) +
      '</w:tbl>';
    const container = document.body.appendChild(document.createElement('div'));
    const editor = createDocxEditor({
      container,
      document: pageFixture(2, table),
      mode: 'edit',
      fonts: [],
    });
    const witness = handlerWitness(rows + ' rows');
    const root = container.querySelector<HTMLElement>('.docx-pages')!;
    let moving: Event | undefined;
    const searches: string[] = [];
    const find = tableSearch.findTableInteractionAt;
    // Count the search itself. The table select handle also searches, from another file, in a
    // handler with the same name.
    const search = spyOn(tableSearch, 'findTableInteractionAt').mockImplementation((...args) => {
      if (readHandler(editorFrames())?.includes('/' + DIVIDER_FILE + ':'))
        searches.push(moving?.currentTarget === root ? 'pages' : 'document');
      return find(...args);
    });
    try {
      const surface = editor.surface!;
      const selection = surface.state().selection;
      const revision = surface.session.packageRevision();
      const page = surface.layout().pages[0]!;
      const text = page.fragments[0]!;
      const grid = page.fragments.find((fragment) => fragment.kind === 'table')!;
      if (text.kind !== 'paragraph' || grid.kind !== 'table') throw new Error('Unexpected fixture');
      const block = grid.rows[0]!.cells[0]!.blocks[0]!;
      if (block.kind !== 'paragraph') throw new Error('Expected a paragraph in the cell');
      const painted = (id: string) =>
        [...root.querySelectorAll<HTMLElement>('[data-paragraph-id][data-start]')].find(
          (element) => element.dataset.paragraphId === id
        )!;
      const handle = () => container.querySelector<HTMLElement>('.docx-table-divider-handle');
      const overText = { x: text.box.x + 10, y: text.box.y + text.box.height / 2 };
      const overDivider = {
        x: grid.box.x + grid.columnEdges[1]!,
        y: grid.box.y + grid.rows[0]!.box.height / 2,
      };
      const move = (
        label: string,
        target: EventTarget,
        at: { x: number; y: number },
        from: string[],
        handlers: string[],
        shown: boolean
      ) => {
        moving = new PointerEvent('pointermove', {
          bubbles: true,
          pointerId: 1,
          pointerType: 'mouse',
          clientX: (page.contentBox.x + at.x) * PX_PER_PT,
          clientY: (page.contentBox.y + at.y) * PX_PER_PT,
        });
        // Each listener reads the path of the event, also when it does not search.
        witness.capture(moving, 'composedPath');
        searches.length = 0;
        target.dispatchEvent(moving);
        expect(searches, `${label}, ${rows} rows: divider searches by listener`).toEqual(from);
        witness.expect(label, handlers);
        expect(handle()?.style.cursor, label).toBe(shown ? 'col-resize' : undefined);
      };
      // The select handle reads the path too: it ignores a move that starts outside the surface.
      const both = [
        DIVIDER,
        DIVIDER_DOCUMENT,
        'handler:surface-table-select-handle.ts:onPointerMove',
      ];
      const line = painted(text.paragraphId);
      const inCell = painted(block.paragraphId);
      move('text', line, overText, ['pages'], both, false);
      move('divider', inCell, overDivider, ['pages'], both, true);
      move('handle', handle()!, overDivider, ['document'], both, true);
      move('back to text', line, overText, ['pages'], both, false);
      container.addEventListener('pointermove', (event) => event.stopPropagation(), { once: true });
      move('stopped by the host', inCell, overDivider, ['pages'], [DIVIDER], true);
      move('document', document, overDivider, [], both, false);
      expect(surface.state().selection).toEqual(selection);
      expect(surface.session.packageRevision()).toBe(revision);
      witness.done();
      checked('table-divider-' + rows, [DIVIDER], witness.proof(DIVIDER));
      checked(
        'table-divider-document-' + rows,
        [DIVIDER_DOCUMENT],
        witness.proof(DIVIDER_DOCUMENT)
      );
    } finally {
      search.mockRestore();
      witness.restore();
      editor.destroy();
      container.remove();
    }
  });
}

test('context menu read limits on a field in a text box', () => {
  const box = mountFieldBox();
  const { editor, surface, container, layout, field, boxPages } = box;
  const witness = handlerWitness('context menu');
  const advisory = otherPageAdvisory('context menu', PAGE_COUNT);
  try {
    expect(layout.pages).toHaveLength(PAGE_COUNT);
    editor.focus();
    const before = surface.state().selection;
    const watch = box.watch('pointer');
    // The handler asks the pages whether the press marked a field in a note.
    witness.capture(box.root, 'hasAttribute');
    const menu = (label: string, budget: PageBudget, handlers: string[]) => {
      const { otherReads } = watch.measure('context menu ' + label, budget, box.menu);
      witness.expect(label, handlers);
      advisory.add(label, otherReads, budget.maxOtherReads);
    };
    box.press();
    witness.expect('press', []);

    // Another menu that takes the event first keeps the selection in the body.
    container.addEventListener('contextmenu', (event) => event.preventDefault(), {
      capture: true,
      once: true,
    });
    menu('prevented', {}, []);
    expect(surface.activeScope()).toEqual({ kind: 'body' });
    expect(surface.state().selection).toEqual(before);
    expect(boxPages).toHaveLength(0);

    menu('field', FIELD_BUDGET, [MENU]);
    // The monitor counted the layout of the open box, and the pages did not change.
    expect(boxPages.length).toBeGreaterThan(0);
    expect(surface.publishedLayout()).toBe(layout);
    expect(surface.activeScope()).toMatchObject({
      kind: 'frame',
      drawingNodeId: box.drawingNodeId,
    });
    const { anchor, head } = surface.state().selection;
    expect(anchor).toEqual(head);
    expect(head.paragraphId).toBe(field.paragraphId);
    expect(head.offset).toBeGreaterThanOrEqual(field.start);
    expect(head.offset).toBeLessThanOrEqual(field.end);
    expect(surface.fieldUpdateState().atSelection).toBe(true);
    witness.done();
    advisory.report();
    checked('context-menu-field', [MENU], witness.proof(MENU));
  } finally {
    witness.restore();
    box.destroy();
  }
});

test('pointer selection read limits on 2 pages', () => verifyPointer(2, 'edit'));

// Separate a full sweep from the smaller set of binary search probes.
test('pointer selection read limits on 8 pages', () => verifyPointer(8, 'edit'));

// Viewing mode keeps pointer selection and refuses edits. The page and
// order limits are the same as in editing mode or lower.
test('pointer selection read limits in viewing mode', () => verifyPointer(2, 'view'));

// The large fixture checks the same limits. It is too slow for every
// check:reads run, so its name does not match the 'read limits' filter.
test('pointer selection page scans on 128 pages', () => verifyPointer(128, 'edit'));
