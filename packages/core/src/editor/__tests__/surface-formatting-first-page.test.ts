// A toolbar read has the lines of the caret's w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) before it
// reads the paragraph's formatting. When that line read shows which page opens the paragraph, the
// formatting read starts there. It must answer exactly as a scan from the first page, in any
// order of reads.

import { expect, test } from 'bun:test';
import { paragraphFormattingEntry } from '../surface-formatting-index.ts';
import { formattingAt } from '../surface-formatting.ts';
import { expectSameEntry, formattingReference } from './surface-formatting-reference.ts';
import { lay, load, para } from '../../layout/__tests__/table-row-keep-fixtures.ts';
import { fragmentParagraphs } from '../../layout/line-segments.ts';
import {
  carryParagraphPageRoutes,
  paragraphLinesFor,
  paragraphLinesIndex,
  paragraphOpeningPage,
} from '../../layout/paragraph-lines.ts';
import { pageNamedParagraphs, paragraphFragmentsOnPage } from '../../layout/story-fragments.ts';
import type { PageRecord, SemanticLayout } from '../../layout/semantic-records.ts';

const words = (count: number) => 'word '.repeat(count);
const p = (text: string, properties = '') =>
  `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}` +
  `${text ? `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>` : ''}</w:p>`;
// A deleted paragraph mark (w:del, CT_TrackChange, ECMA-376 Part 1 §17.13.5.15). A view that
// resolves it joins the paragraph to the next one.
const joined = (text: string) => p(text, '<w:rPr><w:del w:id="1" w:author="A"/></w:rPr>');
const cell = (content: string) =>
  `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const row = (cells: readonly string[], header = false) =>
  `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells.map(cell).join('')}</w:tr>`;
const table = (rows: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid>${'<w:gridCol w:w="2400"/>'.repeat(2)}</w:tblGrid>${rows}</w:tbl>`;
const BODY =
  p(words(60)) +
  joined(words(400)) +
  joined(words(3)) +
  p(words(250), '<w:ind w:left="720"/>') +
  table(
    row([p('head'), p('head')], true) +
      row([
        p(words(300)) + joined(words(200)) + p(words(200)) + table(row([p('n'), p('')])) + p(''),
        p(words(9)),
      ]).repeat(3)
  ) +
  p('') +
  joined('') +
  p('tail') +
  // Page breaks open this paragraph (w:br, CT_Br, §17.3.3.1).
  '<w:p><w:r><w:br w:type="page"/></w:r><w:r><w:t>after</w:t></w:r></w:p>' +
  joined(words(300)) +
  p('') +
  para('end');

const view = (layout: SemanticLayout, pages: readonly PageRecord[] = layout.pages) => ({
  ...layout,
  pages,
});
const firstLine = (layout: SemanticLayout, id: string) =>
  paragraphLinesFor(layout, id)[0]?.pageIndex;

/** The layout with its `pages` list counting each visit to a page other than `own`. */
function counted(layout: SemanticLayout, own = -1) {
  const work = { visits: 0 };
  const pages = new Proxy(layout.pages as PageRecord[], {
    get(target, key, receiver) {
      if (typeof key === 'string' && /^\d+$/.test(key) && Number(key) !== own) work.visits += 1;
      return Reflect.get(target, key, receiver);
    },
  });
  return { layout: view(layout, pages), work };
}

for (const displayMode of ['all-markup', 'proposed', 'original'] as const) {
  test(`every read order answers as a scan from the first page: ${displayMode}`, () => {
    const whole = lay(load(BODY), 15, { displayMode });
    const { pages } = whole;
    expect(pages.length).toBeGreaterThan(12);
    const ids = [...new Set(pages.flatMap((page) => [...pageNamedParagraphs(page)])), 'missing'];
    let laterStarts = 0;
    // The complete list, the first pages of a document that is opening, and views of some pages.
    const views = [
      pages,
      pages.slice(0, 1),
      pages.slice(0, 5),
      pages.slice(4),
      pages.filter((_, at) => at % 3 !== 1),
      pages.slice(0, 9).concat(pages.slice(11)),
    ];
    for (const shown of views)
      for (const seed of [1, 7, 42, 1234]) {
        let state = seed;
        const random = () => (state = (state * 1103515245 + 12345) % 2147483648) / 2147483648;
        const layout = view(whole, shown);
        const reference = formattingReference();
        // Even seeds read few paragraphs. Odd seeds go past the switch to the complete index.
        const pool = seed % 2 ? ids : ids.slice(-12);
        for (let read = 0; read < 90; read += 1) {
          const id = pool[Math.floor(random() * pool.length)]!;
          const empty = random() < 0.3;
          const from = random() < 0.8 ? paragraphOpeningPage(layout, id) : undefined;
          if (from) laterStarts += 1;
          expectSameEntry(
            paragraphFormattingEntry(layout, id, empty, from),
            reference(layout, id, empty)
          );
        }
      }
    expect(laterStarts).toBeGreaterThan(200);
  });
}

test('an opening page is the first page that draws the paragraph', () => {
  const seen = { opened: 0, unknown: 0 };
  for (const displayMode of ['all-markup', 'proposed', 'original'] as const) {
    const whole = lay(load(BODY), 15, { displayMode });
    const ids = new Set(whole.pages.flatMap((page) => [...pageNamedParagraphs(page)]));
    // Each paragraph gets its own copy, because the lookup changes after 32 paragraphs.
    for (const shown of [
      whole.pages,
      whole.pages.slice(4),
      whole.pages.filter((_, at) => at % 5 !== 2),
    ])
      for (const id of ids) {
        const layout = view(whole, shown);
        const draws = (page: PageRecord) =>
          paragraphFragmentsOnPage(page).some((part) => fragmentParagraphs(part).includes(id));
        const opening = paragraphOpeningPage(layout, id);
        if (opening === undefined) seen.unknown += 1;
        else {
          seen.opened += 1;
          expect(opening).toBe(shown.findIndex(draws));
          expect(shown[opening]!.index).toBe(firstLine(layout, id)!);
        }
      }
  }
  expect(seen.opened).toBeGreaterThan(200);
  expect(seen.unknown).toBeGreaterThan(0);
});

test('a line read that does not check each earlier page names no opening page', () => {
  const layout = lay(load(BODY));
  const ids = [...new Set(layout.pages.flatMap((page) => [...pageNamedParagraphs(page)]))];
  expect(ids.length).toBeGreaterThan(33);
  const many = view(layout);
  // After 32 paragraphs, the line lookup goes to the paragraph's pages without a walk.
  const opened = ids.slice(0, 33).map((id) => paragraphOpeningPage(many, id) !== undefined);
  expect(opened.slice(0, 32)).toContain(true);
  expect(opened[32]).toBe(false);
  const complete = view(layout);
  paragraphLinesIndex(complete);
  expect(paragraphLinesFor(complete, ids.at(-1)!).length).toBeGreaterThan(0);
  expect(paragraphOpeningPage(complete, ids.at(-1)!)).toBeUndefined();
});

test('a joined paragraph whose first line is after its first fragment keeps that fragment', () => {
  const layout = lay(load(BODY), 15, { displayMode: 'proposed' });
  let later = 0;
  for (const id of new Set(layout.pages.flatMap((page) => [...pageNamedParagraphs(page)]))) {
    const named = layout.pages.find((page) =>
      paragraphFragmentsOnPage(page).some((fragment) => fragment.paragraphId === id)
    );
    const from = firstLine(layout, id);
    if (!named || from === undefined || named.index >= from) continue;
    later += 1;
    const alone = view(layout);
    expect(paragraphOpeningPage(alone, id)).toBeUndefined();
    const entry = paragraphFormattingEntry(alone, id, false, paragraphOpeningPage(alone, id));
    expect(paragraphFragmentsOnPage(named)).toContain(entry!.fragment);
    expectSameEntry(entry, formattingReference()(alone, id));
    // The next layout can reuse the pages of the lines. That list omits the first fragment's
    // page, so a read of the listed pages cannot show which page opens the paragraph.
    const next = view(layout);
    carryParagraphPageRoutes(alone, next);
    expect(firstLine(next, id)).toBe(from);
    expect(paragraphOpeningPage(next, id)).toBeUndefined();
    expect(toolbar(next, id)).toEqual(toolbar(view(layout), id));
    expectSameEntry(paragraphFormattingEntry(next, id), formattingReference()(view(layout), id));
  }
  // Without this case, the first line alone would look like a sufficient proof.
  expect(later).toBeGreaterThan(0);
});

const PAGES = 128;
const long = lay(
  load(
    Array.from({ length: PAGES }, (_, at) =>
      [p('first', at ? '<w:pageBreakBefore/>' : ''), p('second'), p('')].join('')
    ).join('')
  )
);
const onPage = (at: number) =>
  paragraphFragmentsOnPage(long.pages[at]!).map((fragment) => fragment.paragraphId);
const caret = (paragraphId: string) => ({
  anchor: { paragraphId, offset: 0 },
  head: { paragraphId, offset: 0 },
});
const toolbar = (layout: SemanticLayout, id: string) =>
  formattingAt(layout, caret(id), undefined, undefined, null, [id]);

test('formatting at a caret visits no other page after the caret has its lines', () => {
  expect(long.pages).toHaveLength(PAGES);
  const last = PAGES - 1;
  const { layout, work } = counted(long, last);
  // Text, then its neighbor, then an empty paragraph, which reads its paragraph mark.
  for (const id of onPage(last)) {
    paragraphLinesFor(layout, id);
    work.visits = 0;
    const read = toolbar(layout, id);
    expect(work.visits).toBe(0);
    expect(read).toEqual(toolbar(view(long), id));
  }
  // The counter sees a read that starts at the first page.
  const control = counted(long, last);
  paragraphFormattingEntry(control.layout, onPage(last)[0]!);
  expect(control.work.visits).toBe(last);
});

test('a toolbar read near the start of a long document stays on its page', () => {
  const { layout, work } = counted(long, 0);
  const [id] = onPage(0);
  paragraphLinesFor(layout, id!);
  work.visits = 0;
  toolbar(layout, id!);
  expect(work.visits).toBe(0);
});

test('a fragment without lines before the first line keeps its formatting', () => {
  const id = onPage(3)[0]!;
  const own = paragraphFragmentsOnPage(long.pages[3]!)[0]!;
  const bare = { ...own, lines: [], indent: { ...own.indent, left: 36 } };
  const page = (index: number, body: readonly unknown[], header?: readonly unknown[]) =>
    ({
      ...long.pages[0]!,
      index,
      fragments: body,
      ...(header ? { header: { fragments: header } } : {}),
    }) as unknown as PageRecord;
  const cases = {
    // A header has fragment 0 on each page.
    header: [page(0, []), page(1, [], [bare]), page(2, [], [own])],
    // The later fragment 0 opens another paragraph, which draws this one's line.
    'another name': [page(0, []), page(1, [bare]), page(2, [{ ...own, paragraphId: 'other' }])],
  };
  for (const pages of Object.values(cases)) {
    const layout = view(long, pages);
    expect(firstLine(layout, id)).toBe(2);
    expect(paragraphOpeningPage(layout, id)).toBeUndefined();
    const entry = paragraphFormattingEntry(layout, id, false, paragraphOpeningPage(layout, id));
    expect(entry!.fragment.indent.left).toBe(36);
    expectSameEntry(entry, formattingReference()(layout, id));
  }
});
