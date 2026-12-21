// A new page index or sheet origin does not change a table's cells.
// A new header, note, or anchored text box can change them independently.
import { expect, test } from 'bun:test';
import { tableContextAt } from '../semantic-cell-selection.ts';
import { paragraphFragmentsOf, type PageRecord, type SemanticLayout } from '../semantic-records.ts';
import { remapPage } from '../hf-layout.ts';
import type { AnchoredDrawingRecord } from '../drawing-layout.ts';
import { lay, load, para, row, table } from './table-row-keep-fixtures.ts';

test('moving an unchanged table does not visit each body block again', () => {
  const part = load(
    table(Array.from({ length: 128 }, (_, i) => row('line-' + i, { header: i === 0 })))
  );
  const original = lay(part);
  expect(original.pages.length).toBeGreaterThan(8);
  const target = paragraphFragmentsOf(original.pages[0]!)[0]!.paragraphId;
  let visits = 0;
  const pages = original.pages.map((page) => ({
    ...page,
    fragments: new Proxy(page.fragments, {
      get(target, key, receiver) {
        if (typeof key === 'string' && /^\d+$/.test(key)) ++visits;
        return Reflect.get(target, key, receiver);
      },
    }),
  }));
  const context = tableContextAt({ ...original, pages }, target);
  expect(context).toMatchObject({ rows: 128, columns: 2, rowIndex: 0, columnIndex: 0 });
  expect(visits).toBeGreaterThan(0);
  // A new leading sheet moves the table. Each repeated header still names the first row.
  const leading = lay(load(para('cover'))).pages[0]!;
  const shifted = [
    leading,
    ...pages.map((page, i) => remapPage(page, i + 1, page.box.y + leading.box.height + 12)),
  ];
  visits = 0;
  expect(tableContextAt({ ...original, pages: shifted }, target)).toEqual(context);
  expect(visits).toBe(0);
});

test('one body can have different tables in other stories', () => {
  const body = lay(load(para('Body')));
  const page = body.pages[0]!;
  const source = lay(load(table([row('a'), row('b')]))).pages[0]!;
  const target = paragraphFragmentsOf(source)[0]!.paragraphId;
  const lookup = (extra: Partial<PageRecord>) => {
    const layout: SemanticLayout = { ...body, pages: [{ ...page, ...extra }] };
    return tableContextAt(layout, target);
  };
  expect(lookup({})).toBeNull();
  const { box, fragments } = source;
  const want = { rows: 2, columns: 2, rowIndex: 0, columnIndex: 0 };
  // w:hdr and w:ftr (CT_HdrFtr, ECMA-376 Part 1 §§17.10.4 and 17.10.3).
  for (const kind of ['header', 'footer'] as const) {
    const story = {
      kind,
      variant: 'default' as const,
      partName: '/word/' + kind + '1.xml',
      box,
      fragments,
    };
    expect(lookup(kind === 'header' ? { header: story } : { footer: story })).toMatchObject(want);
  }
  // w:footnote and w:endnote (CT_FtnEdn, §§17.11.10 and 17.11.3).
  for (const noteKind of ['footnote', 'endnote'] as const) {
    const notes = [{ noteKind, noteId: 1, scopeId: noteKind + '-1', mark: '1', box, fragments }];
    expect(
      lookup(
        noteKind === 'footnote'
          ? { footnotes: { kind: 'footnotes', placement: 'pageBottom', notes, box } }
          : { endnotes: { kind: 'endnotes', placement: 'docEnd', notes, box } }
      )
    ).toMatchObject(want);
  }
  // A text box can hold a table (txbxContent, CT_TxbxContent, §20.4.2.38).
  const drawing = {
    x: 0,
    y: 0,
    accessibility: { hidden: false },
    textboxStory: { contentOffset: { x: 0, y: 0 }, fragments },
  } as unknown as AnchoredDrawingRecord;
  expect(lookup({ anchoredDrawings: [drawing] })).toMatchObject(want);
  expect(lookup({})).toBeNull();
});
