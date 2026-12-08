// The table menus a host renders: a press on the grip of a row (`w:tr`, ECMA-376 Part 1,
// 17.4.78), a column (`w:gridCol`, 17.4.16), or a table (`w:tbl`, 17.4.37) selects it and sends a
// `TableMenuSession` to the renderer that `setTableMenuChrome` registered, instead of painting
// the engine's own menu.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { docx, paragraph as p } from './paginated-surface-fixtures.ts';
import { paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { createTableMenuChrome, type TableMenuSession } from '../table-menu-chrome.ts';

const tc = (text: string) => `<w:tc>${p(text)}</w:tc>`;
const tr = (cells: string) => `<w:tr>${cells}</w:tr>`;
const GRID = '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>';
const TABLE = `<w:tbl>${GRID}${tr(tc('A1') + tc('B1'))}${tr(tc('A2') + tc('B2'))}</w:tbl>`;

const containers: HTMLElement[] = [];
afterEach(() => {
  document.getSelection()?.removeAllRanges();
  for (const container of containers.splice(0)) container.remove();
});

function mount() {
  const chrome = createTableMenuChrome();
  const container = document.createElement('div');
  document.body.append(container);
  containers.push(container);
  const result = mountPaginatedSurface(container, docx(p('before') + TABLE + p('after')), {
    scale: 1,
    tableMenus: chrome.requests,
  });
  if (!result.ok) throw new Error(result.reason);
  const surface = result.surface;
  const caretIn = (text: string) => {
    const paragraphId = surface.session
      .paragraphIds()
      .find((id) => paragraphTextFromLayout(surface.layout(), id) === text)!;
    surface.setSelection({ anchor: { paragraphId, offset: 0 }, head: { paragraphId, offset: 0 } });
  };
  const find = (selector: string) => container.querySelector<HTMLButtonElement>(selector)!;
  return { chrome, container, surface, caretIn, find };
}

describe('a host table menu', () => {
  test('a row grip press selects the row and sends a row session, not the engine menu', () => {
    const { chrome, surface, caretIn, find, container } = mount();
    const sessions: TableMenuSession[] = [];
    chrome.setTableMenuChrome({ onRequest: (session) => sessions.push(session) });
    caretIn('B2');
    const grip = find('.docx-table-row-handle');
    grip.click();
    expect(sessions).toHaveLength(1);
    const [session] = sessions;
    expect(session!.kind).toBe('row');
    expect(session!.trigger).toBe('pointer');
    expect(session!.tableId).toBe(grip.dataset.tableId!);
    expect(session!.anchor.bottom).toBeGreaterThanOrEqual(session!.anchor.top);
    expect(container.querySelector('.docx-table-handle-menu')).toBeNull();
    expect(grip.getAttribute('aria-expanded')).toBe('true');
    expect(surface.state().cellSelection?.rows).toEqual({ from: 1, to: 1 });
    // Escape in the host menu: the focus returns to the grip.
    session!.close(true);
    expect(session!.signal.aborted).toBe(true);
    expect(grip.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(grip);
  });

  test('a second press on the grip aborts the open session', () => {
    const { chrome, caretIn, find } = mount();
    const sessions: TableMenuSession[] = [];
    chrome.setTableMenuChrome({ onRequest: (session) => sessions.push(session) });
    caretIn('A1');
    find('.docx-table-column-handle').click();
    expect(sessions.map((session) => session.kind)).toEqual(['column']);
    find('.docx-table-column-handle').click();
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.signal.aborted).toBe(true);
  });

  test('a renderer takes only its kinds; the engine paints its own menu for the others', () => {
    const { chrome, caretIn, find, container } = mount();
    const sessions: TableMenuSession[] = [];
    chrome.setTableMenuChrome({
      kinds: ['column'],
      onRequest: (session) => sessions.push(session),
    });
    caretIn('A1');
    find('.docx-table-row-handle').click();
    expect(sessions).toHaveLength(0);
    expect(container.querySelector('.docx-table-handle-menu')).not.toBeNull();
  });

  test('the table grip opens a table session only while a renderer takes tables', () => {
    const { chrome, surface, caretIn, find } = mount();
    caretIn('A1');
    expect(find('.docx-table-select-handle').hasAttribute('aria-haspopup')).toBe(false);
    const sessions: TableMenuSession[] = [];
    const dispose = chrome.setTableMenuChrome({
      onRequest: (session) => sessions.push(session),
    });
    caretIn('A2');
    const handle = find('.docx-table-select-handle');
    expect(handle.getAttribute('aria-haspopup')).toBe('menu');
    handle.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(sessions.map((session) => session.kind)).toEqual(['table']);
    expect(surface.state().cellSelection?.rows).toEqual({ from: 0, to: 1 });
    sessions[0]!.cancel();
    dispose();
    caretIn('A1');
    expect(find('.docx-table-select-handle').hasAttribute('aria-haspopup')).toBe(false);
  });

  test('a press on another grip closes the open menu, also when the host keeps it', () => {
    const { chrome, caretIn, find } = mount();
    const sessions: TableMenuSession[] = [];
    chrome.setTableMenuChrome({ onRequest: (session) => sessions.push(session) });
    caretIn('A1');
    find('.docx-table-row-handle').click();
    find('.docx-table-column-handle').click();
    expect(sessions.map((session) => session.kind)).toEqual(['row', 'column']);
    expect(sessions[0]!.signal.aborted).toBe(true);
    expect(sessions[1]!.signal.aborted).toBe(false);
    expect(find('.docx-table-row-handle').getAttribute('aria-expanded')).toBe('false');
  });

  test("the engine's own menu closes a host menu of another grip", () => {
    const { chrome, caretIn, find, container } = mount();
    const sessions: TableMenuSession[] = [];
    chrome.setTableMenuChrome({
      kinds: ['column'],
      onRequest: (session) => sessions.push(session),
    });
    caretIn('A1');
    find('.docx-table-column-handle').click();
    expect(sessions).toHaveLength(1);
    find('.docx-table-row-handle').click();
    expect(sessions[0]!.signal.aborted).toBe(true);
    expect(container.querySelector('.docx-table-handle-menu')).not.toBeNull();
  });

  test('a second press on the grip returns the focus from the menu to the grip', () => {
    const { chrome, caretIn, find } = mount();
    chrome.setTableMenuChrome({ onRequest: () => {} });
    caretIn('A1');
    const grip = find('.docx-table-row-handle');
    grip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    (document.activeElement as HTMLElement | null)?.blur();
    grip.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(grip.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(grip);
  });

  test('a registration without a renderer does not hide the fallback renderer', () => {
    const { chrome, caretIn, find, container } = mount();
    const sessions: TableMenuSession[] = [];
    chrome.setTableMenuChrome(
      { onRequest: (session) => sessions.push(session) },
      { fallback: true }
    );
    chrome.setTableMenuChrome({});
    caretIn('A1');
    find('.docx-table-row-handle').click();
    expect(sessions.map((session) => session.kind)).toEqual(['row']);
    expect(container.querySelector('.docx-table-handle-menu')).toBeNull();
  });

  test('the table grip names the menu while a renderer takes tables', () => {
    const { chrome, caretIn, find } = mount();
    caretIn('A1');
    const selectName = find('.docx-table-select-handle').getAttribute('aria-label');
    chrome.setTableMenuChrome({ onRequest: () => {} });
    caretIn('A2');
    const menuName = find('.docx-table-select-handle').getAttribute('aria-label');
    expect(menuName).not.toBe(selectName);
    expect(find('.docx-table-select-handle').title).toContain(menuName!);
  });

  test('viewing mode aborts an open session', () => {
    const { chrome, surface, caretIn, find } = mount();
    const sessions: TableMenuSession[] = [];
    chrome.setTableMenuChrome({ onRequest: (session) => sessions.push(session) });
    caretIn('A1');
    find('.docx-table-row-handle').click();
    surface.setEditingMode('view');
    expect(sessions[0]!.signal.aborted).toBe(true);
  });
});
