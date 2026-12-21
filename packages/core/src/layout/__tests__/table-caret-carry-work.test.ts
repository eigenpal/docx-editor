// A layout pass publishes a new layout object for each edit. The table caret context of a
// w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) in a w:tc (CT_Tc, §17.4.65) of a w:tr (CT_Row,
// §17.4.78) of a w:tbl (CT_Tbl, §17.4.37) can carry to that layout. A carry with nothing to
// carry must not visit the pages. A carry to the same page list must not compare them.
import { expect, test } from 'bun:test';
import { tableContextAt } from '../semantic-cell-selection.ts';
import type { PageRecord, SemanticLayout } from '../semantic-records.ts';
import { paragraphFragmentsOfBlocks } from '../semantic-record-queries.ts';
import { carryTableCaretContexts } from '../table-caret-context.ts';
import { lay, load, para, row, table } from './table-row-keep-fixtures.ts';

let reads = 0;
/** The same pages, in a list that counts each page read. */
const counted = (pages: readonly PageRecord[]): readonly PageRecord[] =>
  new Proxy(pages, {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key)) reads += 1;
      return Reflect.get(target, key, receiver);
    },
  });

/** A table on the first page, a vertical merge in it, and body text on the next pages. */
function document() {
  const rows = [
    row('A', { firstTcPr: '<w:vMerge w:val="restart"/>' }),
    row('B', { first: '<w:p/>', firstTcPr: '<w:vMerge/>' }),
    row('C'),
  ];
  const laid = lay(load(para('lead') + table(rows) + para('body', 1).repeat(240)));
  expect(laid.pages.length).toBeGreaterThan(4);
  const pages = counted(laid.pages);
  const layout: SemanticLayout = { ...laid, pages };
  const ids = laid.pages.flatMap((page) =>
    paragraphFragmentsOfBlocks(page.fragments).map((fragment) => fragment.paragraphId)
  );
  const cells = laid.pages[0]!.fragments.filter((block) => block.kind === 'table');
  const inCell = paragraphFragmentsOfBlocks(cells)[0]!.paragraphId;
  return { layout, inCell, lastBody: ids.at(-1)! };
}

test('a carry from a layout that no read has seen visits no page', () => {
  const { layout } = document();
  const next: SemanticLayout = { ...layout, pages: counted([...layout.pages]) };
  reads = 0;
  carryTableCaretContexts(layout, next);
  // The former carry compared both page lists before it found nothing to carry.
  expect(reads).toBe(0);
});

test('a carry to the same page list keeps the answers without a page visit', () => {
  const { layout, inCell, lastBody } = document();
  const merged = tableContextAt(layout, inCell)!;
  expect(merged).toMatchObject({ rows: 3, columns: 2, rowIndex: 0, columnIndex: 0 });
  expect(tableContextAt(layout, lastBody)).toBeNull();
  const next: SemanticLayout = { ...layout, revision: layout.revision + 1 };
  reads = 0;
  carryTableCaretContexts(layout, next);
  expect(tableContextAt(next, inCell)).toEqual(merged);
  expect(tableContextAt(next, lastBody)).toBeNull();
  expect(reads).toBe(0);
});

test('a carry to a new list of the same pages compares them once and keeps the answers', () => {
  const { layout, inCell } = document();
  const merged = tableContextAt(layout, inCell)!;
  const next: SemanticLayout = { ...layout, pages: counted([...layout.pages]) };
  reads = 0;
  carryTableCaretContexts(layout, next);
  // Each slot is read once in each list. The same records draw the same text box stories.
  expect(reads).toBe(2 * layout.pages.length);
  reads = 0;
  expect(tableContextAt(next, inCell)).toEqual(merged);
  expect(reads).toBe(0);
});
