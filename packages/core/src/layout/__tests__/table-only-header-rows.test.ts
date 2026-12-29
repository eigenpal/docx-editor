// A table where every row is a `w:tblHeader` row (CT_OnOff, ECMA-376 Part 1 §17.4.49) has no
// body row below its header group. From compatibility mode 15 the group stays whole and moves
// to the next page, also when a footnote on the current page leaves a band shorter than it.
//
// The page is 350pt by 210pt with 20pt margins: a 170pt body of exact 14pt lines. The
// footnote separator and every note line are exact 14pt lines too.
import { describe, expect, test } from 'bun:test';
import { createLayoutSession } from '../layout-session.ts';
import { headerGroupMoves, type KeptRowSource } from '../table-row-keeps.ts';
import {
  cite,
  EXACT,
  expectComplete,
  layoutProbe,
  names,
  pages,
  rows,
  TAIL,
  tbl,
} from './footnote-row-band-fixtures.ts';

const headers = (count: number, trPr = '') =>
  tbl(rows(count, new Map(), (_n, spec) => ({ ...spec, trPr: `${trPr}<w:tblHeader/>` })));
const oneNote = new Map([[1, 1]]);
const ABOVE = cite('ABOVE', 1);
const rowText = (count: number) => names(count).join(' ');

describe('a table with only header rows beside a footnote', () => {
  // The note leaves 142pt on its page. Eleven rows need 154pt: more than that, less than a page.
  test('moves whole to the next page', () => {
    const laid = layoutProbe(ABOVE + headers(11) + TAIL, oneNote, undefined, 1, 15);
    expect(pages(laid.layout)).toEqual(['ABOVE1 | 1', `${rowText(11)} TAIL | `]);
    expect(laid.fixedPoint).toBe(true);
    expectComplete(laid.layout, ['ABOVE1', ...names(11), 'TAIL'], [1]);
  });

  test('moves whole when its rows cannot split', () => {
    const laid = layoutProbe(
      ABOVE + headers(11, '<w:cantSplit/>') + TAIL,
      oneNote,
      undefined,
      1,
      15
    );
    expect(pages(laid.layout)).toEqual(['ABOVE1 | 1', `${rowText(11)} TAIL | `]);
  });

  test('breaks between rows before mode 15', () => {
    const laid = layoutProbe(ABOVE + headers(11) + TAIL, oneNote, undefined, 1, 14);
    expect(laid.layout.pages.map((page) => page.fragments.at(-1)!.kind)).toEqual([
      'table',
      'paragraph',
    ]);
    expectComplete(laid.layout, ['ABOVE1', ...names(11), 'TAIL'], [1]);
  });

  test('passes the short columns of a page that two sections share', () => {
    const sectionEnd = (text: string, columns: number) =>
      `<w:p><w:pPr>${EXACT}<w:sectPr><w:type w:val="continuous"/><w:pgSz w:w="7000" w:h="4200"/>` +
      '<w:pgMar w:top="400" w:bottom="400" w:left="400" w:right="400" w:header="0" w:footer="0"/>' +
      `<w:cols w:num="${columns}" w:space="200"/></w:sectPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const laid = layoutProbe(
      ABOVE + sectionEnd('MID', 1) + headers(11) + sectionEnd('COLS', 3) + TAIL,
      oneNote,
      undefined,
      1,
      15
    );
    expect(pages(laid.layout)[0]).toBe('ABOVE1 MID | 1');
    expect(pages(laid.layout)[1]).toStartWith(rowText(11));
    const table = laid.layout.pages[1]!.fragments[0]!;
    expect(table.box.y).toBeCloseTo(0, 3);
  });

  test('keeps the layout of a fresh open when the table grows past the page band', () => {
    const session = createLayoutSession();
    layoutProbe(ABOVE + headers(8) + TAIL, oneNote, session, 1, 15);
    const edited = layoutProbe(ABOVE + headers(11) + TAIL, oneNote, session, 2, 15);
    const fresh = layoutProbe(ABOVE + headers(11) + TAIL, oneNote, undefined, 1, 15);
    expect(pages(edited.layout)).toEqual(pages(fresh.layout));
  });
});

test('a header group without body rows moves only when it does not fit itself', () => {
  const never = () => {
    throw new Error('no body row to read');
  };
  const source: KeptRowSource = {
    rows: [],
    keepsAt: never,
    breaksAt: never,
    heightOf: never,
    placesWhole: never,
    movesToFreshPage: never,
    openingOf: never,
    opensWithin: never,
    following: never,
  };
  expect(headerGroupMoves(source, -14, -7)).toBe(true);
  expect(headerGroupMoves(source, -14, 30)).toBe(true);
  expect(headerGroupMoves(source, 0, 30)).toBe(false);
});
