import type { SectionPrepass } from '../section-prepass-types.ts';
import { expect, test } from 'bun:test';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { readTableStructure } from '../semantic-table.ts';
import { repeatedHeaderReuseTestRecorder } from '../table-header-repeat-reuse.ts';
import { tableTextUpdateTestRecorder } from '../table-text-session.ts';
import { load, lay, para, row, table } from './table-row-keep-fixtures.ts';

for (const position of [0, 3, 17, 29]) {
  for (const text of ['X', 'long content '.repeat(30)]) {
    test(`incremental table edit equals cold layout at row ${position}, length ${text.length}`, () => {
      const part = load(table(Array.from({ length: 30 }, (_, i) => row(`Row${i}`))));
      const session = createLayoutSession();
      const cache = createParagraphLayoutCache();
      const before = lay(part, 15, { session, cache });
      const beforeOrder = (session.prepass as SectionPrepass).paragraphDocumentOrder;
      const body = part.root.children.find((n) => n.kind === 'body')!;
      const node = body.children.find((n) => n.kind === 'table')! as OoxmlElement;
      const structure = readTableStructure(node, 310, 0)!;
      const paragraphId = structure.rows[position]!.cells[0]!.blocks[0]!.id;
      const op = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 0, text });
      if (!op.ok) throw Error(op.reason);
      const edited = lay(op.part, 15, { session, cache });
      expect((session.prepass as SectionPrepass).paragraphDocumentOrder).toBe(beforeOrder);
      expect(beforeOrder.ranks).toBeUndefined();
      expect(edited.pages).toEqual(lay(op.part).pages);
      if (position === 3 && text === 'X') {
        expect(edited.pages.slice(1).every((page, i) => page === before.pages[i + 1])).toBe(true);
      }
      const restored = lay(part, 15, { session, cache });
      expect(restored.pages).toEqual(lay(part).pages);
    });
  }
}

test('a row text update reuses other pages by identity', async () => {
  const { updateTableText } = await import('../table-text-update.ts');
  const { measurer, styleCascade } = await import('./table-row-keep-fixtures.ts');
  const part = load(table(Array.from({ length: 30 }, (_, i) => row(`Row${i}`))));
  const before = lay(part);
  const body = part.root.children.find((n) => n.kind === 'body')!;
  const node = body.children.find((n) => n.kind === 'table')! as OoxmlElement;
  const structure = readTableStructure(node, 310, 0, styleCascade)!;
  const paragraphId = structure.rows[3]!.cells[0]!.blocks[0]!.id;
  const op = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 0, text: 'X' });
  if (!op.ok) throw Error(op.reason);
  const next = op.part.root.children
    .find((n) => n.kind === 'body')!
    .children.find((n) => n.kind === 'table')! as OoxmlElement;
  const updated = updateTableText(node, next, before.pages, 310, {
    measurer,
    styleCascade,
    producer: 'test',
    nextLineId: () => '',
    displayMode: 'all-markup',
    compatibilityMode: 15,
  });
  expect(updated).not.toBeNull();
  expect(updated!.pages).toEqual(lay(op.part).pages);
});

test('wrapping within an existing row height preserves later checkpoint counters', async () => {
  const { para } = await import('./table-row-keep-fixtures.ts');
  const part = load(
    table(Array.from({ length: 30 }, (_, i) => row(`Row${i}`, { first: para('long', 4) })))
  );
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  lay(part, 15, { session, cache });
  const source = part.root.children
    .find((n) => n.kind === 'body')!
    .children.find((n) => n.kind === 'table')! as OoxmlElement;
  const structure = readTableStructure(source, 310, 0)!;
  const id = structure.rows[3]!.cells[1]!.blocks[0]!.id;
  const edited = applyTreeOp(part, {
    op: 'insertText',
    paragraphId: id,
    offset: 0,
    text: 'extra words that wrap into another line ',
  });
  if (!edited.ok) throw Error(edited.reason);
  expect(lay(edited.part, 15, { session, cache }).pages).toEqual(lay(edited.part).pages);
  const cold = createLayoutSession();
  lay(edited.part, 15, { session: cold });
  expect(session.endLineCounter).toBe(cold.endLineCounter);
  expect(session.checkpoints.map((c) => c.lineCounter)).toEqual(
    cold.checkpoints.map((c) => c.lineCounter)
  );
});

// A row that may split breaks where the lines of its cells decide, so a text edit in it is laid
// out again. A `w:cantSplit` row too tall for a page breaks only at each page bottom.
test('a split row text update matches a cold layout on every continuation page', async () => {
  const { updateTableText } = await import('../table-text-update.ts');
  const { measurer, styleCascade } = await import('./table-row-keep-fixtures.ts');
  const part = load(table([row('Long', { lines: 30, cantSplit: true }), row('Tail')]));
  const before = lay(part);
  const node = part.root.children
    .find((n) => n.kind === 'body')!
    .children.find((n) => n.kind === 'table')! as OoxmlElement;
  const structure = readTableStructure(node, 310, 0, styleCascade)!;
  const paragraphId = structure.rows[0]!.cells[0]!.blocks[0]!.id;
  const op = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 0, text: 'X' });
  if (!op.ok) throw Error(op.reason);
  const next = op.part.root.children
    .find((n) => n.kind === 'body')!
    .children.find((n) => n.kind === 'table')! as OoxmlElement;
  expect(before.pages.length).toBeGreaterThan(2);
  const updated = updateTableText(node, next, before.pages, 310, {
    measurer,
    styleCascade,
    producer: 'test',
    nextLineId: () => '',
    displayMode: 'all-markup',
    compatibilityMode: 15,
  });
  expect(updated).not.toBeNull();
  expect(updated!.pages).toEqual(lay(op.part).pages);
});

test('successive AutoFit width changes match separately parsed layouts', async () => {
  const { para } = await import('./table-row-keep-fixtures.ts');
  const { serializeOoxmlPart, readOoxmlPart } = await import('@docx-editor.dev/core/store');
  const borders =
    '<w:tblBorders>' +
    ['left', 'right', 'insideV'].map((edge) => `<w:${edge} w:val="single" w:sz="4"/>`).join('') +
    '</w:tblBorders>';
  let part = load(
    table(
      Array.from({ length: 30 }, (_, i) =>
        row(`Row${i}`, i === 3 ? { first: para('X'.repeat(45)) } : {})
      ),
      borders
    ).replace('<w:tblLayout w:type="fixed"/>', '')
  );
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const node = part.root.children
    .find((n) => n.kind === 'body')!
    .children.find((n) => n.kind === 'table')! as OoxmlElement;
  const paragraphId = readTableStructure(node, 310, 0)!.rows[3]!.cells[0]!.blocks[0]!.id;
  let previous = lay(part, 15, { session, cache });
  let widthChanges = 0;
  for (const character of 'Width changes ') {
    const edit = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 0, text: character });
    if (!edit.ok) throw Error(edit.reason);
    part = edit.part;
    const updated = lay(part, 15, { session, cache });
    const parsed = readOoxmlPart(serializeOoxmlPart(part), {
      name: '/word/document.xml',
      contentType: 'app/xml',
    });
    if (!parsed.ok) throw Error(parsed.reason);
    expect(updated.pages).toEqual(lay(parsed.part).pages);
    const oldTable = previous.pages[0]!.fragments.find((f) => f.kind === 'table')!;
    const newTable = updated.pages[0]!.fragments.find((f) => f.kind === 'table')!;
    if (JSON.stringify(oldTable.columnEdges) !== JSON.stringify(newTable.columnEdges))
      widthChanges++;
    previous = updated;
  }
  expect(widthChanges).toBeGreaterThan(1);
});

test('a row that ends its page and grows to its minimum leaves room for a thick closing edge', async () => {
  const { cell, para, pages } = await import('./table-row-keep-fixtures.ts');
  // Six 14pt lines, then 42pt `atLeast` rows under a thick compound bottom edge. Row 1 ends the
  // first page. Typed text fills its first cell to the row minimum, so the row keeps its height,
  // but its lines no longer fit with the room its closing edge needs on that page.
  const rule = (edge: string, style = 'single', size = 4) =>
    `<w:${edge} w:val="${style}" w:sz="${size}" w:space="0" w:color="000000"/>`;
  const borders =
    `<w:tblBorders>${['top', 'left', 'right', 'insideV', 'insideH'].map((e) => rule(e)).join('')}` +
    `${rule('bottom', 'thickThinLargeGap', 96)}</w:tblBorders>`;
  const rows = Array.from(
    { length: 14 },
    (_, r) =>
      `<w:tr><w:trPr><w:trHeight w:val="840" w:hRule="atLeast"/></w:trPr>` +
      `${cell(para(`A${r}a`, 1 + (r % 3), { widow: true }))}${cell(para(`A${r}b`, 1, { widow: true }))}</w:tr>`
  );
  const part = load(para('Pre', 6, { widow: true }) + table(rows, borders));
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  lay(part, 15, { session, cache });
  const body = part.root.children.find((n) => n.kind === 'body')!;
  const node = body.children.find((n) => n.kind === 'table')! as OoxmlElement;
  const paragraphId = readTableStructure(node, 310, 0)!.rows[1]!.cells[0]!.blocks[0]!.id;
  const edited = applyTreeOp(part, {
    op: 'insertText',
    paragraphId,
    offset: 0,
    text: 'abcdefghij klmnopqrst uvwxyzabcd ',
  });
  if (!edited.ok) throw Error(edited.reason);
  expect(pages(lay(edited.part, 15, { session, cache }))).toEqual(pages(lay(edited.part)));
});

function editTable(part: ReturnType<typeof load>, position: 'title' | number, text: string) {
  const body = part.root.children.find((n) => n.kind === 'body')!;
  const node = body.children.find((n) => n.kind === 'table')! as OoxmlElement;
  const paragraphId =
    position === 'title'
      ? body.children[0]!.id
      : readTableStructure(node, 310, 0)!.rows[position]!.cells[0]!.blocks[0]!.id;
  const op = applyTreeOp(part, { op: 'insertText', paragraphId, offset: 0, text });
  if (!op.ok) throw Error(op.reason);
  return op.part;
}

const repeatingTable = (secondHeader = false, floating = false) =>
  load(
    para('Title') +
      para('Intro') +
      table(
        Array.from({ length: 54 }, (_, i) =>
          row('Row' + i, { header: i === 0 || (i === 1 && secondHeader) })
        ),
        floating ? '<w:tblpPr w:vertAnchor="text" w:tblpY="1"/>' : ''
      ) +
      (floating ? para('After') : '')
  );

test.each(['inline', 'floating'])(
  'a title edit keeps the following %s table only at unchanged line geometry',
  (position) => {
    const session = createLayoutSession();
    const cache = createParagraphLayoutCache();
    const open = (part: ReturnType<typeof load>) => {
      const result = lay(part, 15, { session, cache });
      expect(result.pages).toEqual(lay(part).pages);
      return result;
    };
    const part = repeatingTable(false, position === 'floating');
    const before = open(part);
    expect(before.pages.length).toBeGreaterThan(2);
    const title = editTable(part, 'title', 'X');
    const after = open(title);
    expect(after.pages[0]).not.toBe(before.pages[0]);
    expect(after.pages[0]!.fragments.at(-1)).toBe(before.pages[0]!.fragments.at(-1));
    expect(after.pages.slice(1).every((page, i) => page === before.pages[i + 1])).toBe(true);
    // Resume at the table. Its saved prefix must contain the edited title.
    const body = editTable(title, 37, 'wrapped text '.repeat(12));
    open(body);
    open(title);
    const taller = open(editTable(title, 'title', 'word '.repeat(23)));
    expect(taller.pages[0]!.fragments.at(-1)).not.toBe(after.pages[0]!.fragments.at(-1));
    open(part);
  }
);

test('a repeated header update preserves body rows and each page occurrence through undo', () => {
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  const part = repeatingTable();
  const next = editTable(part, 0, 'X');
  const before = lay(part, 15, { session, cache });
  const record = tableTextUpdateTestRecorder();
  const repeats = repeatedHeaderReuseTestRecorder();
  try {
    for (const current of [next, part, next]) {
      const changed = lay(current, 15, { session, cache });
      expect(changed.pages).toEqual(lay(current).pages);
      const bodyRows = (pages: typeof changed.pages) =>
        pages.flatMap((page) =>
          page.fragments.flatMap((block) => (block.kind === 'table' ? block.rows.slice(1) : []))
        );
      const previous = bodyRows(before.pages);
      expect(previous).toHaveLength(53);
      expect(bodyRows(changed.pages).every((row, i) => row === previous[i])).toBe(true);
    }
    expect(record.updates).toBe(3);
    expect(repeats.reused).toBeGreaterThan(0);
    const wrapped = editTable(next, 0, 'wrap '.repeat(25));
    const taller = lay(wrapped, 15, { session, cache });
    expect(taller.pages).toEqual(lay(wrapped).pages);
    expect(record.updates).toBe(3);
    expect(taller.pages.length).toBeGreaterThan(before.pages.length);
  } finally {
    record.dispose();
    repeats.dispose();
  }
});

test('the paginator handles an edit inside a multi-row header', () => {
  const session = createLayoutSession();
  const part = repeatingTable(true);
  lay(part, 15, { session });
  const record = tableTextUpdateTestRecorder();
  try {
    const next = editTable(part, 0, 'Y');
    expect(lay(next, 15, { session }).pages).toEqual(lay(next).pages);
    expect(record.updates).toBe(0);
  } finally {
    record.dispose();
  }
});
