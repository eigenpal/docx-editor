import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { expect, test } from 'bun:test';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { createLayoutSession } from '../../layout/layout-session.ts';
import { createParagraphLayoutCache } from '../../layout/layout-cache.ts';
import { readTableStructure } from '../../layout/semantic-table.ts';
import { load, lay, row, table } from '../../layout/__tests__/table-row-keep-fixtures.ts';
import { paintSemanticLayout } from '../semantic-paint.ts';

test('typing preserves unchanged row elements and matches a cold paint', () => {
  const part = load(table(Array.from({ length: 30 }, (_, i) => row(`Row${i}`))));
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const layout = lay(part, 15, { session, cache });
  const container = document.createElement('div');
  paintSemanticLayout(container, layout, { scale: 1 });
  const before = Array.from(container.querySelectorAll('.docx-table-row'));
  const paragraphs = (rowElement: Element) =>
    Array.from(rowElement.querySelectorAll('.docx-paragraph-fragment'));
  const [edited, untouched] = paragraphs(before[3]!);
  const node = part.root.children
    .find((n) => n.kind === 'body')!
    .children.find((n) => n.kind === 'table')! as OoxmlElement;
  const id = readTableStructure(node, 310, 0)!.rows[3]!.cells[0]!.blocks[0]!.id;
  const op = applyTreeOp(part, { op: 'insertText', paragraphId: id, offset: 0, text: 'X' });
  if (!op.ok) throw Error(op.reason);
  const updated = lay(op.part, 15, { session, cache });
  paintSemanticLayout(container, updated, { scale: 1 });
  const after = Array.from(container.querySelectorAll('.docx-table-row'));
  expect(after[0]).toBe(before[0]);
  // The edited row keeps its element; only the edited paragraph inside it is rebuilt.
  expect(after[3]).toBe(before[3]);
  expect(paragraphs(after[3]!)[0]).not.toBe(edited);
  expect(paragraphs(after[3]!)[1]).toBe(untouched);
  expect(after[4]).toBe(before[4]);
  const cold = document.createElement('div');
  paintSemanticLayout(cold, lay(op.part), { scale: 1 });
  expect(container.innerHTML).toBe(cold.innerHTML);
  paintSemanticLayout(container, updated, { scale: 2 });
  expect(container.querySelector('.docx-table-row')).not.toBe(after[0]);
});

/** Painted rows by row id; a row split across pages keeps its first fragment's element. */
function rowElements(container: HTMLElement): Map<string, Element> {
  const rows = new Map<string, Element>();
  for (const element of container.querySelectorAll('.docx-table-row')) {
    const id = (element as HTMLElement).dataset.rowId!;
    if (!rows.has(id)) rows.set(id, element);
  }
  return rows;
}

/** The page index each row is painted on. */
function rowPages(container: HTMLElement): Map<string, number> {
  const pages = new Map<string, number>();
  Array.from(container.children).forEach((page, index) => {
    for (const element of page.querySelectorAll('.docx-table-row'))
      pages.set((element as HTMLElement).dataset.rowId!, index);
  });
  return pages;
}

function rowEditSession(body: string) {
  let part = load(body);
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const container = document.createElement('div');
  paintSemanticLayout(container, lay(part, 15, { session, cache }), { scale: 1 });
  return {
    container,
    get part() {
      return part;
    },
    apply(op: Parameters<typeof applyTreeOp>[1]) {
      const edit = applyTreeOp(part, op);
      if (!edit.ok) throw Error(edit.reason);
      part = edit.part;
      paintSemanticLayout(container, lay(part, 15, { session, cache }), { scale: 1 });
      const cold = document.createElement('div');
      paintSemanticLayout(cold, lay(part), { scale: 1 });
      expect(container.innerHTML).toBe(cold.innerHTML);
    },
  };
}

const tableOf = (part: Parameters<typeof applyTreeOp>[0]) =>
  part.root.children
    .find((n) => n.kind === 'body')!
    .children.find((n) => n.kind === 'table')! as OoxmlElement;

test('a row insert keeps every later row element, including rows that move to the next page', () => {
  const run = rowEditSession(table(Array.from({ length: 40 }, (_, i) => row(`Row${i}`))));
  const before = rowElements(run.container);
  const pagesBefore = rowPages(run.container);
  const node = tableOf(run.part);
  const rows = node.children.filter((n) => n.kind === 'tableRow');
  run.apply({ op: 'insertTableRow', tableId: node.id, rowId: rows[2]!.id, where: 'below' });
  const after = rowElements(run.container);
  const pagesAfter = rowPages(run.container);
  let crossed = 0;
  for (const [id, element] of before) {
    expect(after.get(id)).toBe(element);
    if (pagesAfter.get(id) !== pagesBefore.get(id)) crossed += 1;
  }
  // The insert pushed one row over each later page break.
  expect(crossed).toBeGreaterThan(2);
});

for (const header of [false, true]) {
  test(`a paragraph split preserves rows that leave the first table fragment (header=${header})`, () => {
    // Capture the source before repainting the same w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37).
    // The first w:tr (CT_Row, §17.4.78) in this fixture can set w:tblHeader (CT_OnOff, §17.4.49).
    const rows = Array.from({ length: 40 }, (_, i) =>
      row(`Row${i}`, { header: header && i === 0 })
    );
    const run = rowEditSession(
      '<w:p><w:r><w:t>Before</w:t></w:r></w:p>' +
        table(rows) +
        '<w:p><w:r><w:t>After</w:t></w:r></w:p>'
    );
    const before = rowElements(run.container);
    const pages = rowPages(run.container);
    const body = run.part.root.children.find((n) => n.kind === 'body')! as OoxmlElement;
    const preamble = body.children.find((n) => n.kind === 'paragraph')!;
    run.apply({ op: 'splitParagraph', paragraphId: preamble.id, offset: 3 });
    const after = rowElements(run.container);
    const destinations = rowPages(run.container);
    expect(before.size).toBe(rows.length);
    expect([...before.keys()].some((id) => pages.get(id) === 0 && destinations.get(id) === 1)).toBe(
      true
    );
    for (const [id, element] of before) expect(after.get(id)).toBe(element);
  });
}

test('a page break above a table moves its rows to the next page with their elements', () => {
  const run = rowEditSession(
    '<w:p><w:r><w:t>Before</w:t></w:r></w:p>' +
      table(Array.from({ length: 30 }, (_, i) => row(`Row${i}`)))
  );
  const before = rowElements(run.container);
  const body = run.part.root.children.find((n) => n.kind === 'body')! as OoxmlElement;
  const preamble = body.children.find((n) => n.kind === 'paragraph')!;
  run.apply({ op: 'insertPageBreak', paragraphId: preamble.id, offset: 6 });
  const after = rowElements(run.container);
  let kept = 0;
  for (const [id, element] of before) if (after.get(id) === element) kept += 1;
  // A row now opening a page takes its top border there, but keeps its element.
  expect(kept).toBe(before.size);
});

test('adding and removing a sheet moves unchanged table fragments in both directions', () => {
  const layout = lay(load(table(Array.from({ length: 40 }, (_, i) => row(`Row${i}`)))));
  const first = layout.pages[0]!;
  const shifted = {
    ...layout,
    pages: [
      { ...first, fragments: [] },
      ...layout.pages.map((page) => ({ ...page, index: page.index + 1 })),
    ],
  };
  const container = document.createElement('div');
  const draw = (value: typeof layout, materialize?: Set<number>) => {
    const options = { scale: 1, materialize };
    paintSemanticLayout(container, value, options);
    const cold = document.createElement('div');
    paintSemanticLayout(cold, value, options);
    expect(container.innerHTML).toBe(cold.innerHTML);
    return Array.from(container.querySelectorAll('.docx-table-fragment'));
  };
  const tables = draw(layout);
  expect(tables.length).toBeGreaterThan(2);
  for (const value of [shifted, layout]) {
    const moved = draw(value);
    expect(moved.length).toBe(tables.length);
    expect(moved.every((table, i) => table === tables[i])).toBe(true);
  }
  // Only one destination is visible. Returning to the original page count
  // must not take content from sheets that now hold only an empty frame.
  expect(draw(shifted, new Set([2]))[0]).toBe(tables[1]);
  expect(draw(layout)[1]).toBe(tables[1]);
});

test('a change in tab origin or a second destination requires separate block elements', () => {
  const layout = lay(load('<w:p><w:r><w:t>Start</w:t><w:tab/><w:t>End</w:t></w:r></w:p>'));
  const page = layout.pages[0]!;
  for (const duplicate of [true, false]) {
    const container = document.createElement('div');
    paintSemanticLayout(container, layout, { scale: 1 });
    const original = container.querySelector('.docx-paragraph-fragment');
    const pages = [
      duplicate ? page : { ...page, fragments: [] },
      {
        ...page,
        index: 1,
        contentBox: duplicate ? page.contentBox : { ...page.contentBox, x: page.contentBox.x + 5 },
      },
    ];
    const next = { ...layout, pages };
    paintSemanticLayout(container, next, { scale: 1 });
    const cold = document.createElement('div');
    paintSemanticLayout(cold, next, { scale: 1 });
    expect(container.innerHTML).toBe(cold.innerHTML);
    expect(container.lastElementChild!.querySelector('.docx-paragraph-fragment')).not.toBe(
      original
    );
  }
});

test('a page that gives or receives a paragraph keeps its stationary paragraphs', () => {
  const layout = lay(load('<w:p><w:r><w:t>Item</w:t></w:r></w:p>'.repeat(6)));
  const page = layout.pages[0]!;
  expect(page.fragments).toHaveLength(6);
  const split = {
    ...layout,
    pages: [
      { ...page, fragments: page.fragments.slice(0, 5) },
      { ...page, index: 1, fragments: page.fragments.slice(5) },
    ],
  };
  const container = document.createElement('div');
  const paragraphs = () => Array.from(container.querySelectorAll('.docx-paragraph-fragment'));
  paintSemanticLayout(container, layout);
  const old = paragraphs();
  for (const next of [split, layout]) {
    paintSemanticLayout(container, next);
    const cold = document.createElement('div');
    paintSemanticLayout(cold, next);
    expect(container.innerHTML).toBe(cold.innerHTML);
    expect(paragraphs().map((node) => old.indexOf(node))).toEqual([0, 1, 2, 3, 4, 5]);
  }
});

test('a changed paragraph does not prevent its unchanged neighbor from moving sheets', () => {
  const layout = lay(
    load('<w:p><w:r><w:t>Start</w:t></w:r></w:p><w:p><w:r><w:t>End</w:t></w:r></w:p>')
  );
  const page = layout.pages[0]!;
  const [first, second] = page.fragments;
  if (first?.kind !== 'paragraph' || second?.kind !== 'paragraph')
    throw Error('expected two paragraphs');
  const line = second.lines[0]!;
  const edited = {
    ...second,
    lines: [{ ...line, spans: [{ ...line.spans[0]!, text: 'New' }] }],
  };
  const moved = {
    ...layout,
    pages: [
      { ...page, fragments: [] },
      { ...page, index: 1, fragments: [{ ...first }, edited] },
    ],
  };
  const container = document.createElement('div');
  const paragraphs = () => container.querySelectorAll('.docx-paragraph-fragment');
  paintSemanticLayout(container, layout);
  const old = Array.from(paragraphs());
  for (const next of [moved, layout]) {
    paintSemanticLayout(container, next);
    const cold = document.createElement('div');
    paintSemanticLayout(cold, next);
    expect(container.innerHTML).toBe(cold.innerHTML);
    expect(paragraphs()[0] === old[0]).toBe(true);
    expect(paragraphs()[1] === old[1]).toBe(false);
  }
});
