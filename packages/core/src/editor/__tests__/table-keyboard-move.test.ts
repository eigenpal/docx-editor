// Moving a whole table with the keyboard (issue #2354): Up or Down on the focused select
// handle, or the row-move chord while the whole table is selected, moves the table one block.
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

const table = (props = '') =>
  `<w:tbl>${props}<w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid><w:tr><w:tc>${p('cell')}</w:tc></w:tr></w:tbl>`;
const BODY = p('one') + table() + p('two') + p('three');

const containers: HTMLElement[] = [];
afterEach(() => {
  for (const container of containers.splice(0)) container.remove();
});

function mount(body = BODY) {
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const result = mountPaginatedSurface(container, docx(body), { scale: 1, author: 'Mover' });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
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
  return { surface, handle, pages };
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

  test('stays at the edges of the story', () => {
    const { surface, handle } = mount(table() + p('only'));
    handle().focus();
    key(handle(), 'ArrowUp');
    key(handle(), 'ArrowDown');
    expect(order(surface)).toEqual(['[T]', 'only']);
  });

  test('steps over a block-level content control one block at a time', () => {
    // A block-level `sdt` (§17.5.2.29) is one block of the story, so a step passes it whole.
    const control = (lock = '') =>
      `<w:sdt><w:sdtPr>${lock}</w:sdtPr><w:sdtContent>${p('ctl')}</w:sdtContent></w:sdt>`;
    const up = mount(p('one') + control() + table() + p('two'));
    up.handle().focus();
    key(up.handle(), 'ArrowUp');
    expect(order(up.surface)).toEqual(['one', '[T]', 'ctl', 'two']);
    // A locked control keeps its content; the table moves past it.
    const locked = '<w:lock w:val="sdtContentLocked"/>';
    const down = mount(p('one') + table() + control(locked) + p('two'));
    down.handle().focus();
    key(down.handle(), 'ArrowDown');
    expect(order(down.surface)).toEqual(['one', 'ctl', '[T]', 'two']);
    expect(down.surface.state().lastRejection ?? null).toBeNull();
    down.surface.undo();
    expect(order(down.surface)).toEqual(['one', '[T]', 'ctl', 'two']);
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
    const { surface, pages } = mount();
    surface.setEditingMode('suggest');
    selectWholeTable(surface);
    const before = surface.refusalCount();
    key(pages, 'ArrowDown', chord);
    expect(order(surface)).toEqual(['one', '[T]', 'two', 'three']);
    expect(surface.state().lastRejection).toBe(SUGGESTING_TABLE_MOVE_REFUSAL);
    expect(surface.refusalCount()).toBe(before + 1);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(
      pages.ownerDocument.querySelector(`.${EDITOR_ANNOUNCER_CLASS}`)?.textContent
    ).toBeTruthy();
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
});
