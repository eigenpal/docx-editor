// A new column width can move a word of a joined paragraph across the page cut of a split row
// and keep every line count and height. The table then updates in place. Every read that finds
// its pages must still give what a complete layout of the same content gives.
import { describe, expect, test } from 'bun:test';
import type { OoxmlPart } from '@docx-editor.dev/core/store';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { documentOrder, documentOrderIndex, indexPositions } from '../document-order.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import { fragmentHolding, logicalLineSegments } from '../line-segments.ts';
import {
  paragraphLinesFor,
  paragraphLinesIndex,
  paragraphLinesPageTraversals,
} from '../paragraph-lines.ts';
import { pagesHoldingRange, rangeMayShowOnPages, selectionRects } from '../selection-rects.ts';
import {
  paragraphFragmentsOf,
  type SemanticLayout,
  type TableFragmentRecord,
} from '../semantic-records.ts';
import { tableFormattingMembers } from '../table-fragment-facts.ts';
import { tableTextUpdateTestRecorder } from '../table-text-session.ts';
import { lay, load, measurer } from './table-row-keep-fixtures.ts';

type View = 'proposed' | 'original';
// Tracked changes of a paragraph mark in its w:rPr (CT_ParaRPr). All are CT_TrackChange:
// w:del, w:ins, w:moveFrom and w:moveTo, ECMA-376 Part 1 §§17.13.5.15, 17.13.5.20, 17.13.5.21
// and 17.13.5.26.
const tracked = (kind: 'del' | 'ins' | 'moveFrom' | 'moveTo') =>
  `<w:rPr><w:${kind} w:id="1" w:author="Reviewer"/></w:rPr>`;
const DELETED = tracked('del');
const p = (text: string, mark = '') =>
  '<w:p><w:pPr><w:widowControl w:val="0"/>' +
  `<w:spacing w:before="0" w:after="0" w:line="280" w:lineRule="exact"/>${mark}</w:pPr>` +
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const row = (...cells: string[]) =>
  `<w:tr>${cells.map((c) => `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/></w:tcPr>${c}</w:tc>`).join('')}</w:tr>`;
/** Automatic columns: text in the first row changes the width of the second one. */
const table = (...rows: string[]) =>
  '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
  `<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows.join('')}</w:tbl>`;

const words = (count: number, seed: number) =>
  Array.from({ length: count }, (_, i) =>
    'abcdefgh'.slice(0, 1 + ((i * i * 7 + i * 3 + seed * 5) % 8))
  ).join(' ');

const idsOn = (layout: SemanticLayout) =>
  layout.pages.map((page) => {
    const drawn = new Set<string>();
    const named = new Set<string>();
    for (const fragment of paragraphFragmentsOf(page)) {
      named.add(fragment.paragraphId);
      for (const line of fragment.lines)
        for (const segment of logicalLineSegments(line)) drawn.add(segment.paragraphId);
    }
    return { drawn: [...drawn], held: new Set([...drawn, ...named]) };
  });
const tables = (layout: SemanticLayout) =>
  layout.pages.flatMap((page) =>
    page.fragments.filter((block): block is TableFragmentRecord => block.kind === 'table')
  );

/** Reads that can keep an answer for the next layout, so that a stale one would be reused. */
function warm(layout: SemanticLayout, ids: readonly string[]): void {
  documentOrderIndex(layout);
  for (const id of ids) {
    paragraphLinesFor(layout, id);
    fragmentHolding(layout, id);
  }
  for (const fragment of tables(layout)) tableFormattingMembers(fragment);
}

/** Line ids come from either joined paragraph, by the way the layout was made. */
const withoutLineIds = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value, (key, held) =>
      key === 'id' && typeof held === 'string' && held.startsWith('line:') ? undefined : held
    ) ?? 'null'
  );

/** Every read against a traversal of all pages and against a complete layout. */
function expectComplete(
  layout: SemanticLayout,
  part: OoxmlPart,
  ids: readonly string[],
  displayMode: View
): void {
  const cold = lay(part, 15, { displayMode });
  const pages = idsOn(layout);
  expect(pages).toEqual(idsOn(cold));
  const order = documentOrder(layout);
  expect(order).toEqual(documentOrder(cold));
  const lines = paragraphLinesIndex(cold);
  for (const id of ids) {
    expect(withoutLineIds(paragraphLinesFor(layout, id))).toEqual(
      withoutLineIds(lines.get(id) ?? [])
    );
    expect(withoutLineIds(fragmentHolding(layout, id))).toEqual(
      withoutLineIds(fragmentHolding(cold, id))
    );
  }
  expect(tables(layout).map(tableFormattingMembers)).toEqual(
    tables(cold).map(tableFormattingMembers)
  );
  const body = new Set(order);
  const model = ids.filter((id) => body.has(id));
  for (const names of [order, model]) {
    const index = indexPositions(names);
    const step = Math.ceil(names.length / 6);
    for (let from = 0; from < names.length; from += step)
      for (let to = from; to < names.length; to += step) {
        // A page is in the range when its first and last paragraphs surround a part of it.
        const expected = pages.flatMap(({ held }, page) => {
          const places = [...held].flatMap((id) => index.get(id) ?? []);
          return Math.min(...places) <= to && Math.max(...places) >= from ? [page] : [];
        });
        const anchor = { paragraphId: names[from]!, offset: 0 };
        const head = {
          paragraphId: names[to]!,
          offset: lines.get(names[to]!)!.at(-1)!.line.range.end,
        };
        expect(pagesHoldingRange(layout, anchor, head, index).map((page) => page.index)).toEqual(
          expected
        );
        for (const selection of [
          { anchor, head },
          { anchor: head, head: anchor },
        ])
          expect(selectionRects(layout, selection, names, measurer)).toEqual(
            selectionRects(cold, selection, names, measurer)
          );
        for (const page of pages.keys())
          expect(rangeMayShowOnPages(layout, new Set([page]), names[from]!, names[to]!)).toBe(
            rangeMayShowOnPages(cold, new Set([page]), names[from]!, names[to]!)
          );
      }
  }
}

function edit(part: OoxmlPart, op: Parameters<typeof applyTreeOp>[1]): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw Error(result.reason);
  return result.part;
}

type Edit = Parameters<typeof applyTreeOp>[1];
/** Types `text` in one paragraph, then deletes it again. */
const typed = (paragraphId: string, text: string): Edit[] => [
  ...Array.from(text, (_, offset) => ({
    op: 'insertText' as const,
    paragraphId,
    offset,
    text: text[offset]!,
  })),
  ...Array.from(text, (_, at) => ({
    op: 'deleteText' as const,
    paragraphId,
    start: text.length - at - 1,
    end: text.length - at,
  })),
];

/** Makes the edits, undoes them all, and makes them again, with one retained session. */
function reflow(
  body: string,
  edits: (ids: readonly string[]) => readonly Edit[],
  displayMode: View = 'proposed'
) {
  let part = load(body);
  const ids = paragraphs(part);
  const options = {
    displayMode,
    session: createLayoutSession(),
    cache: createParagraphLayoutCache(),
  };
  let layout = lay(part, 15, options);
  const recorder = tableTextUpdateTestRecorder();
  const counts = { moved: 0, kept: 0 };
  const show = (next: OoxmlPart) => {
    warm(layout, ids);
    const drawn = () => JSON.stringify(idsOn(layout).map((page) => page.drawn));
    const before = drawn();
    const updates = recorder.updates;
    part = next;
    layout = lay(part, 15, options);
    if (recorder.updates > updates) {
      const kept = drawn() === before;
      counts[kept ? 'kept' : 'moved'] += 1;
      if (kept) {
        // The pages of the last read still hold, so the next one visits no other page.
        const visits = paragraphLinesPageTraversals();
        const lines = paragraphLinesFor(layout, ids[1]!);
        expect(paragraphLinesPageTraversals() - visits).toBe(
          new Set(lines.map((placed) => placed.pageIndex)).size
        );
      }
    }
    expectComplete(layout, part, ids, displayMode);
  };
  const history = [part];
  try {
    for (const op of edits(ids)) {
      show(edit(part, op));
      history.push(part);
    }
    for (const earlier of history.slice(0, -1).reverse()) show(earlier);
    for (const later of history.slice(1)) show(later);
  } finally {
    recorder.dispose();
  }
  return counts;
}

function paragraphs(part: OoxmlPart): string[] {
  const found: string[] = [];
  const visit = (node: OoxmlPart['root'] | OoxmlPart['root']['children'][number]): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'paragraph') found.push(node.id);
    for (const child of node.children) visit(child);
  };
  visit(part.root);
  return found;
}

/** The offset where the first page of a split row ends, for `text` as one paragraph. */
function pageEnd(text: string): number {
  const part = load(table(row(p('a'), p('bb')), row(p(text), p('cc'))) + p('After'));
  const lines = paragraphLinesFor(lay(part, 15), paragraphs(part)[2]!);
  return lines.filter((placed) => placed.pageIndex === 0).at(-1)!.line.range.end;
}

const joinedTable = (...joined: string[]) =>
  table(row(p('a'), p('bb')), row(joined.join(''), p('cc'))) + p('After');

describe.each([
  ['a deleted mark', 'proposed', 0, [tracked('del')]],
  ['a mark moved away', 'proposed', 2, [tracked('moveFrom')]],
  ['an inserted mark', 'original', 3, [tracked('ins')]],
  ['a mark moved here', 'original', 4, [tracked('moveTo')]],
  ['two deleted marks', 'proposed', 8, [DELETED, DELETED]],
] as const)('a paragraph joined by %s', (_, view, seed, marks) => {
  test('keeps complete page reads while typing in another row moves its text', () => {
    const text = words(110 + seed, seed);
    const cut = pageEnd(text);
    const starts = marks.length === 1 ? [0, cut] : [0, 40, cut];
    const members = starts.map((start, at) => p(text.slice(start, starts[at + 1]), marks[at]));
    const { moved, kept } = reflow(joinedTable(...members), (ids) => typed(ids[1]!, 'www'), view);
    expect(moved).toBeGreaterThan(0);
    expect(kept).toBeGreaterThan(0);
  });
});

test('text in an empty joined paragraph adds it to the page reads', () => {
  reflow(joinedTable(p('', DELETED), p('second paragraph')), (ids) => typed(ids[2]!, 'first'));
});

test('a joined paragraph in a repeated header row keeps complete page reads', () => {
  const header = row(p('Head', DELETED) + p('er'), p('b')).replace(
    '<w:tr>',
    '<w:tr><w:trPr><w:tblHeader/></w:trPr>'
  );
  const rows = Array.from({ length: 14 }, (_, at) => row(p(`r${at}`), p('x')));
  const counts = reflow(table(header, ...rows) + p('After'), (ids) => [
    ...typed(ids[4]!, 'wwww'),
    { op: 'deleteText', paragraphId: ids[0]!, start: 0, end: 4 },
    { op: 'insertText', paragraphId: ids[0]!, offset: 0, text: 'Head' },
  ]);
  expect(counts.kept).toBeGreaterThan(0);
});
