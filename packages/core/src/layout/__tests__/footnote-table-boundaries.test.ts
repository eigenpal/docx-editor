import { describe, expect, test } from 'bun:test';
import { createLayoutSession } from '../layout-session.ts';
import { continuedRow } from '../note-table-reference-band.ts';
import {
  bandOf,
  cite,
  layoutProbe,
  noteLines,
  pages,
  tbl,
  tr,
} from './footnote-row-band-fixtures.ts';
import { para } from './table-row-keep-fixtures.ts';

const notes = new Map([[1, 2]]);
const firstRow = tbl([tr({ name: 'R1', note: 1 })]);

function keptTable(blank = cite(''), extra = '', headingKeeps = true) {
  const fullRow = (content: string) =>
    '<w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/><w:gridSpan w:val="2"/></w:tcPr>' +
    content +
    '</w:tc></w:tr>';
  const cited = cite('Ref', 1).replace('</w:p>', '<w:r><w:br/><w:t>More</w:t></w:r></w:p>');
  return tbl([
    fullRow(cite('Heading', undefined, headingKeeps ? '<w:keepNext/>' : '')),
    fullRow(para('Line', 9) + blank + cited + cite('Tail') + extra),
  ]);
}

describe('page breaks at table footnote references', () => {
  test('the first row follows its note across edits to the preceding paragraph', () => {
    const session = createLayoutSession();
    for (const [rev, n] of [10, 7, 10].entries()) {
      const body = para('Intro', n) + firstRow;
      const laid = layoutProbe(body, notes, session, rev + 1);
      const target = n === 7 ? 0 : 1;
      expect(bandOf(laid, 1).page).toBe(target);
      expect(noteLines(laid.layout, target, 1)).toBe(2);
      expect(pages(laid.layout)).toEqual(pages(layoutProbe(body, notes).layout));
      expect(laid.fixedPoint).toBe(true);
    }
  });

  test('a kept paragraph prevents independent eviction of the opening row', () => {
    const laid = layoutProbe(cite('Heading', undefined, '<w:keepNext/>') + firstRow, notes);
    expect(bandOf(laid, 1).band.evictable).toBe(false);
    expect(laid.fixedPoint).toBe(true);
  });

  test('the outer row can split below a complete nested table', () => {
    const nested = tbl([tr({ name: 'N', note: 1 })]);
    const laid = layoutProbe(tbl([tr({ name: 'O', second: nested + para('Tail', 16) })]), notes);
    expect(pages(laid.layout)).toEqual([
      'Oa Na Nb1 Tail1 Tail2 Tail3 Tail4 Tail5 Tail6 Tail7 Tail8 | 1',
      'Tail9 Tail10 Tail11 Tail12 Tail13 Tail14 Tail15 Tail16 | ',
    ]);
    expect(bandOf(laid, 1).band.bottom).toBe(14);
    expect(noteLines(laid.layout, 0, 1)).toBe(2);
    expect(laid.fixedPoint).toBe(true);
  });

  test('a short row keeps its whole box around a nested reference', () => {
    const nested = tbl([tr({ name: 'N', note: 1 })]);
    const laid = layoutProbe(tbl([tr({ name: 'O', second: nested + para('Tail', 2) })]), notes);
    expect(bandOf(laid, 1).band.bottom).toBe(42);
    expect(noteLines(laid.layout, 0, 1)).toBe(2);
    expect(laid.fixedPoint).toBe(true);
  });

  test('the start of the row stays with the heading when the reference moves', () => {
    const laid = layoutProbe(keptTable(), notes, undefined, 1, 11);
    expect(pages(laid.layout)).toEqual([
      'Heading Line1 Line2 Line3 Line4 Line5 Line6 Line7 Line8 Line9 | ',
      'Ref1 More Tail | 1',
    ]);
    const row = continuedRow(laid.layout.pages[1]);
    expect(row?.cells[0]?.blocks).toHaveLength(3);
    expect(bandOf(laid, 1).band.bottom).toBe(28);
    expect(noteLines(laid.layout, 1, 1)).toBe(2);
    expect(laid.fixedPoint).toBe(true);
  });

  test('the move needs a blank line, a kept start and room for the rest of the row', () => {
    for (const body of [
      keptTable(cite('Content')),
      keptTable(cite(''), para('End', 16)),
      keptTable(cite(''), '', false),
    ]) {
      const laid = layoutProbe(body, notes, undefined, 1, 11);
      expect(bandOf(laid, 1).page).toBe(0);
      expect(noteLines(laid.layout, 1, 1)).toBe(2);
      expect(laid.fixedPoint).toBe(true);
    }
  });
});
