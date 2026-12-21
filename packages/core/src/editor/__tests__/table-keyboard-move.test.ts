// Moving a whole table with the keyboard (issue #2354): Up or Down on the focused select
// handle, or the row-move chord while the whole table is selected, moves the table past one
// paragraph or table.
//
// `tbl` (Table), ECMA-376 §17.4.37, `CT_Tbl`: the move relocates the `w:tbl` element among the
// block-level content of its story.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { EDITOR_ANNOUNCER_CLASS } from '../editor-announcer.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx, paragraph as p } from './paginated-surface-fixtures.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { wholeTableCellSelection } from '../../layout/semantic-cell-selection.ts';
import { SUGGESTING_TABLE_MOVE_REFUSAL } from '../surface-suggesting-structure.ts';
import { TABLE_MOVE_LOCKED_REFUSAL } from '../surface-table-move-gaps.ts';
import { TABLE_MOVE_AT_BOTTOM, TABLE_MOVE_AT_TOP } from '../surface-table-keyboard-move.ts';

const table = (props = '') =>
  `<w:tbl>${props}<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>${p('cell')}</w:tc></w:tr></w:tbl>`;
const BODY = p('one') + table() + p('two') + p('three');

const mounted: Array<{ surface: PaginatedSurface; container: HTMLElement }> = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

// One region can receive two refusals in succession. Wait for the text of the
// requested refusal, even if a delayed callback first supplies the previous one.
async function expectAnnouncement(container: HTMLElement, message: string) {
  const announced = () => container.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`)?.textContent;
  for (let attempt = 0; attempt < 100 && announced() !== message; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  expect(announced()).toBe(message);
}

function mount(body = BODY) {
  const container = document.createElement('div');
  document.body.append(container);
  const result = mountPaginatedSurface(container, docx(body), { scale: 1, author: 'Mover' });
  if (!result.ok) {
    container.remove();
    throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  }
  mounted.push({ surface: result.surface, container });
  const surface = result.surface;
  const cell = surface.session
    .paragraphIds()
    .find((id) => paragraphTextFromLayout(surface.layout(), id) === 'cell');
  if (cell) {
    surface.setSelection({
      anchor: { paragraphId: cell, offset: 0 },
      head: { paragraphId: cell, offset: 0 },
    });
  }
  const handle = () => container.querySelector<HTMLButtonElement>('.docx-table-select-handle')!;
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  return { surface, handle, pages, container };
}

/** Body-level blocks, tables as `[T]`. */
function order(surface: PaginatedSurface): string[] {
  return surface
    .layout()
    .pages.flatMap((page) => page.fragments)
    .map((fragment) =>
      fragment.kind === 'table'
        ? '[T]'
        : paragraphTextFromLayout(surface.layout(), fragment.paragraphId)
    );
}

const key = (target: Element, name: string, init: KeyboardEventInit = {}) =>
  target.dispatchEvent(
    new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init })
  );

/** The row-move chord off Apple platforms, which the test environment reports. */
const chord = { altKey: true, shiftKey: true };

function selectWholeTable(surface: PaginatedSurface): void {
  const tableId = surface
    .layout()
    .pages[0]!.fragments.find((fragment) => fragment.kind === 'table')!.tableId;
  surface.setCellSelection(wholeTableCellSelection(surface.layout(), tableId)!);
}

describe('the focused table handle', () => {
  test('names its keys, and Up and Down move the table one block', () => {
    const { surface, handle } = mount();
    expect(handle().getAttribute('aria-keyshortcuts')).toBe('ArrowUp ArrowDown');
    handle().focus();
    key(handle(), 'ArrowDown');
    expect(order(surface)).toEqual(['one', 'two', '[T]', 'three']);
    expect(document.activeElement).toBe(handle());
    key(handle(), 'ArrowUp');
    key(handle(), 'ArrowUp');
    expect(order(surface)).toEqual(['[T]', 'one', 'two', 'three']);
  });

  test('each step is one undo step', () => {
    const { surface, handle } = mount(BODY + p('four'));
    handle().focus();
    key(handle(), 'ArrowDown');
    key(handle(), 'ArrowDown');
    expect(order(surface)).toEqual(['one', 'two', 'three', '[T]', 'four']);
    surface.undo();
    expect(order(surface)).toEqual(['one', 'two', '[T]', 'three', 'four']);
    surface.undo();
    expect(order(surface)).toEqual(['one', '[T]', 'two', 'three', 'four']);
  });

  test('stays at the edges of the story, and the key says why', () => {
    const { surface, handle } = mount(table() + p('only'));
    const revision = surface.session.packageRevision();
    handle().focus();
    key(handle(), 'ArrowUp');
    expect(surface.state().lastRejection).toBe(TABLE_MOVE_AT_TOP);
    key(handle(), 'ArrowDown');
    // A paragraph must stay after the last table of a story.
    expect(surface.state().lastRejection).toBe(TABLE_MOVE_AT_BOTTOM);
    expect(order(surface)).toEqual(['[T]', 'only']);
    expect(surface.session.packageRevision()).toBe(revision);
    expect(document.activeElement).toBe(handle());
  });

  test('the row-move chord at the edges of the story reports the refusal', async () => {
    const { surface, pages, container } = mount(table() + p('only'));
    selectWholeTable(surface);
    key(pages, 'ArrowUp', chord);
    expect(surface.state().lastRejection).toBe(TABLE_MOVE_AT_TOP);
    key(pages, 'ArrowDown', chord);
    expect(surface.state().lastRejection).toBe(TABLE_MOVE_AT_BOTTOM);
    expect(order(surface)).toEqual(['[T]', 'only']);
    // The polite live region reads the reason in the reader's language.
    await expectAnnouncement(
      container,
      'The table is already at the bottom. A paragraph must stay after it.'
    );
  });

  test('steps into a content control and out of it, one paragraph at a time', () => {
    // A block-level `sdt` (§17.5.2.29) is transparent: the table stops between its paragraphs.
    const control = (lock = '') =>
      `<w:sdt><w:sdtPr>${lock}</w:sdtPr><w:sdtContent>${p('S1')}${p('S2')}</w:sdtContent></w:sdt>`;
    const { surface, handle } = mount(p('P1') + control() + table() + p('P2'));
    handle().focus();
    key(handle(), 'ArrowUp');
    expect(order(surface)).toEqual(['P1', 'S1', '[T]', 'S2', 'P2']);
    expect(document.activeElement).toBe(handle());
    key(handle(), 'ArrowUp');
    expect(order(surface)).toEqual(['P1', '[T]', 'S1', 'S2', 'P2']);
    surface.undo();
    expect(order(surface)).toEqual(['P1', 'S1', '[T]', 'S2', 'P2']);
    // A locked control (`w:lock`, §17.5.2.23) stops the table, and the key says why.
    const locked = mount(p('P1') + control('<w:lock w:val="contentLocked"/>') + table() + p('P2'));
    const revision = locked.surface.session.packageRevision();
    locked.handle().focus();
    key(locked.handle(), 'ArrowUp');
    expect(locked.surface.session.packageRevision()).toBe(revision);
    expect(locked.surface.state().lastRejection).toBe(TABLE_MOVE_LOCKED_REFUSAL);
  });

  test('suggesting mode refuses the move with a reason', () => {
    const { surface, handle } = mount();
    surface.setEditingMode('suggest');
    handle().focus();
    key(handle(), 'ArrowDown');
    expect(order(surface)).toEqual(['one', '[T]', 'two', 'three']);
    expect(surface.state().lastRejection).toBe(SUGGESTING_TABLE_MOVE_REFUSAL);
  });

  test('a positioned table stays where its anchor puts it', () => {
    const floating = table('<w:tblPr><w:tblpPr w:tblpY="2000"/></w:tblPr>');
    const { surface, handle } = mount(p('one') + floating + p('two') + p('three'));
    const before = surface.session.packageRevision();
    handle().focus();
    key(handle(), 'ArrowDown');
    expect(surface.session.packageRevision()).toBe(before);
  });
});

describe('the row-move chord with the whole table selected', () => {
  test('moves the table, and keeps it selected for the next step', () => {
    const { surface, pages } = mount(p('one') + table() + p('two') + p('three') + p('four'));
    selectWholeTable(surface);
    key(pages, 'ArrowDown', chord);
    expect(order(surface)).toEqual(['one', 'two', '[T]', 'three', 'four']);
    expect(surface.state().cellSelection).not.toBeNull();
    key(pages, 'ArrowDown', chord);
    expect(order(surface)).toEqual(['one', 'two', 'three', '[T]', 'four']);
  });

  test('a refused move says why, once, and in the live region', async () => {
    const { surface, pages, container } = mount();
    surface.setEditingMode('suggest');
    selectWholeTable(surface);
    const before = surface.refusalCount();
    key(pages, 'ArrowDown', chord);
    expect(order(surface)).toEqual(['one', '[T]', 'two', 'three']);
    expect(surface.state().lastRejection).toBe(SUGGESTING_TABLE_MOVE_REFUSAL);
    expect(surface.refusalCount()).toBe(before + 1);
    await expectAnnouncement(
      container,
      "Turn off suggesting to move the table. Moving a table can't be suggested."
    );
  });

  test('a caret in a cell keeps moving rows, not the table', () => {
    const rows = `<w:tr><w:tc>${p('a')}</w:tc></w:tr><w:tr><w:tc>${p('b')}</w:tc></w:tr>`;
    const twoRows = `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`;
    const { surface, pages } = mount(p('one') + twoRows + p('two'));
    const b = surface.session
      .paragraphIds()
      .find((id) => paragraphTextFromLayout(surface.layout(), id) === 'b')!;
    surface.setSelection({
      anchor: { paragraphId: b, offset: 0 },
      head: { paragraphId: b, offset: 0 },
    });
    key(pages, 'ArrowUp', chord);
    expect(order(surface)).toEqual(['one', '[T]', 'two']);
    expect(surface.session.bodyText()).toContain('b\na');
  });

  test('after undo, the range over every cell still moves the table', () => {
    const rows = `<w:tr><w:tc>${p('a')}</w:tc></w:tr><w:tr><w:tc>${p('b')}</w:tc></w:tr>`;
    const twoRows = `<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>${rows}</w:tbl>`;
    const { surface, pages } = mount(p('one') + p('two') + twoRows + p('three'));
    selectWholeTable(surface);
    key(pages, 'ArrowUp', chord);
    expect(order(surface)).toEqual(['one', '[T]', 'two', 'three']);
    // Undo leaves a text range from the first cell to the last.
    surface.undo();
    expect(order(surface)).toEqual(['one', 'two', '[T]', 'three']);
    const ids = surface.session.paragraphIds();
    const idOf = (text: string) =>
      ids.find((id) => paragraphTextFromLayout(surface.layout(), id) === text)!;
    // A range from one cell into another selects whole cells, as a drag does.
    surface.setSelection({
      anchor: { paragraphId: idOf('a'), offset: 0 },
      head: { paragraphId: idOf('b'), offset: 1 },
    });
    expect(surface.state().cellSelection?.cellIds).toHaveLength(2);
    key(pages, 'ArrowUp', chord);
    expect(order(surface)).toEqual(['one', '[T]', 'two', 'three']);
    // A range inside one row still moves that row.
    surface.setSelection({
      anchor: { paragraphId: idOf('b'), offset: 0 },
      head: { paragraphId: idOf('b'), offset: 1 },
    });
    key(pages, 'ArrowUp', chord);
    expect(order(surface)).toEqual(['one', '[T]', 'two', 'three']);
    expect(surface.session.bodyText()).toContain('b\na');
  });
});
