// Up and Down through table cells (ECMA-376 Part 1 §17.4.78 `w:tr`, §17.4.65 `w:tc`).
//
// Reading order lists a row's cells one after another, so Down from the last line of a cell
// went to the next cell in the SAME row. Down goes to the cell below in the same grid column,
// and out of the table past its last row; entering a table lands in the cell under the caret.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { caretAt, paragraphTextFromLayout } from '../../layout/semantic-interaction.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { docx } from './paginated-surface-fixtures.ts';

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
afterEach(() => {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
});

const p = (text: string) => (text ? `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` : '<w:p/>');
const tc = (content: string, props = '') =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/>${props}</w:tcPr>${content}</w:tc>`;
const tbl = (columns: number, rows: string[]) =>
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>' +
  '<w:gridCol w:w="3000"/>'.repeat(columns) +
  '</w:tblGrid>' +
  rows.map((cells) => `<w:tr>${cells}</w:tr>`).join('') +
  '</w:tbl>';

function mount(body: string) {
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, docx(body), { scale: 1 });
  if (!opened.ok) throw new Error(opened.reason);
  mounted.push({ surface: opened.surface, container });
  const surface = opened.surface;
  /** The paragraph whose text is `text`. */
  const id = (text: string): string => {
    const found = surface.session
      .paragraphIds()
      .find((paragraphId) => paragraphTextFromLayout(surface.layout(), paragraphId) === text);
    if (!found) throw new Error(`no paragraph ${text}`);
    return found;
  };
  const at = (text: string, offset = 0) => {
    const paragraphId = id(text);
    surface.setSelection({ anchor: { paragraphId, offset }, head: { paragraphId, offset } });
  };
  const press = (direction: 'up' | 'down'): string => {
    surface.navigate(direction);
    return (
      paragraphTextFromLayout(surface.layout(), surface.state().selection.head.paragraphId) ?? ''
    );
  };
  return { surface, id, at, press };
}

describe('Up and Down in a table', () => {
  const grid =
    p('Before') + tbl(2, [tc(p('A1')) + tc(p('B1')), tc(p('A2')) + tc(p('B2'))]) + p('After');

  test('Down from a cell goes to the cell below, not the next cell in the row', () => {
    const { at, press } = mount(grid);
    at('A1');
    expect(press('down')).toBe('A2');
    at('B1', 1);
    expect(press('down')).toBe('B2');
  });

  test('Up from a cell goes to the cell above', () => {
    const { at, press } = mount(grid);
    at('A2');
    expect(press('up')).toBe('A1');
    at('B2');
    expect(press('up')).toBe('B1');
  });

  test('Down past the last row and Up past the first row leave the table', () => {
    const { at, press } = mount(grid);
    at('A2');
    expect(press('down')).toBe('After');
    at('B1');
    expect(press('up')).toBe('Before');
  });

  test('entering the table lands in the cell under the caret', () => {
    const { surface, id, at, press } = mount(
      p('Before') +
        tbl(2, [tc(p('A1')) + tc(p('B1')), tc(p('A2')) + tc(p('B2'))]) +
        p('After after after after after after after after after after')
    );
    const b1 = caretAt(surface.layout(), { paragraphId: id('B1'), offset: 0 })!;
    // A caret in "After" under column B goes up into B2.
    const after = 'After after after after after after after after after after';
    const offsets = Array.from({ length: after.length + 1 }, (_, offset) => offset);
    const under = offsets.find(
      (offset) => caretAt(surface.layout(), { paragraphId: id(after), offset })!.x >= b1.x
    )!;
    at(after, under);
    expect(press('up')).toBe('B2');
    expect(press('up')).toBe('B1');
    expect(press('up')).toBe('Before');
    // From "Before" at its start, Down enters the first column.
    at('Before');
    expect(press('down')).toBe('A1');
  });

  test('a cell with several paragraphs is walked line by line first', () => {
    const { at, press } = mount(
      tbl(2, [tc(p('A1 one') + p('A1 two')) + tc(p('B1')), tc(p('A2')) + tc(p('B2'))]) + p('After')
    );
    at('A1 one');
    expect(press('down')).toBe('A1 two');
    expect(press('down')).toBe('A2');
    expect(press('up')).toBe('A1 two');
  });

  test('a cell that spans columns is the cell below each column it covers', () => {
    const { at, press } = mount(
      tbl(2, [tc(p('A1')) + tc(p('B1')), tc(p('Wide'), '<w:gridSpan w:val="2"/>')]) + p('After')
    );
    at('B1');
    expect(press('down')).toBe('Wide');
    at('Wide');
    expect(press('up')).toBe('A1');
  });

  test('leaving a cell that spans columns goes to the column under the caret', () => {
    const wide = 'Wide wide wide wide wide wide wide wide end';
    const { surface, id, at, press } = mount(
      tbl(2, [
        tc(p('A1')) + tc(p('B1')),
        tc(p(wide), '<w:gridSpan w:val="2"/>'),
        tc(p('A3')) + tc(p('B3')),
      ]) + p('After')
    );
    const b1 = caretAt(surface.layout(), { paragraphId: id('B1'), offset: 0 })!;
    expect(
      caretAt(surface.layout(), { paragraphId: id(wide), offset: wide.length })!.x
    ).toBeGreaterThan(b1.x);
    at(wide, wide.length);
    expect(press('up')).toBe('B1');
    at(wide, wide.length);
    expect(press('down')).toBe('B3');
    at(wide);
    expect(press('down')).toBe('A3');
  });

  test('Up from the first row of a nested table at the top of its cell leaves the outer table', () => {
    const nested = tbl(2, [tc(p('N1')) + tc(p('M1')), tc(p('N2')) + tc(p('M2'))]);
    const { at, press } = mount(
      p('Before') +
        tbl(2, [tc(p('A1')) + tc(p('B1')), tc(nested + p('Outer A2 end')) + tc(p('B2'))]) +
        p('After')
    );
    at('M1');
    expect(press('up')).toBe('A1');
    at('Outer A2 end');
    expect(press('up')).toBe('N2');
    at('A1');
    expect(press('down')).toBe('N1');
  });

  test('a vertically merged cell is skipped to the row past the merge', () => {
    const { at, press } = mount(
      tbl(2, [
        tc(p('Merged'), '<w:vMerge w:val="restart"/>') + tc(p('B1')),
        tc(p(''), '<w:vMerge/>') + tc(p('B2')),
        tc(p('A3')) + tc(p('B3')),
      ]) + p('After')
    );
    at('Merged');
    expect(press('down')).toBe('A3');
    at('B2');
    expect(press('down')).toBe('B3');
  });

  test('leaving the last row of a nested table goes to the outer cell below', () => {
    const nested = tbl(2, [tc(p('N1')) + tc(p('M1')), tc(p('N2')) + tc(p('M2'))]);
    const { at, press } = mount(
      tbl(2, [tc(nested + p('Outer A1 end')) + tc(p('B1')), tc(p('A2')) + tc(p('B2'))]) + p('After')
    );
    at('N1');
    expect(press('down')).toBe('N2');
    expect(press('down')).toBe('Outer A1 end');
    expect(press('down')).toBe('A2');
    at('M2');
    expect(press('down')).toBe('Outer A1 end');
  });
});
