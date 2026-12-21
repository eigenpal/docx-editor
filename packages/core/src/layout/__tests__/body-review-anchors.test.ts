import { expect, test } from 'bun:test';
import { TreeDocumentStore } from '../../store/store/tree-store.ts';
import { bodyReviewAnchors } from '../body-review-anchors.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { paragraphFragmentsOf, type PageRecord } from '../semantic-records.ts';
import { anchorLineY, reviewAnchorIndex, reviewPosition } from '../review-support.ts';
import { lay, load } from './table-row-keep-fixtures.ts';

function compare(page: PageRecord, fresh = page) {
  const compact = bodyReviewAnchors(page);
  const expected = reviewAnchorIndex({ pages: [fresh] }, paragraphFragmentsOf);
  expect([...compact.keys()]).toEqual([...expected.keys()]);
  for (const [id, anchor] of compact) {
    const original = expected.get(id)!;
    expect([anchor.pageIndex, anchor.contentY, anchor.fragmentY]).toEqual([
      original.pageIndex,
      original.contentY,
      original.fragmentY,
    ]);
    for (const offset of [0, 1, 2, 5, 1000])
      expect(anchorLineY(anchor, id, offset)).toBe(anchorLineY(original, id, offset));
  }
}

test('opening more pages reuses unchanged body anchors without moving earlier layouts', () => {
  const page = lay(load('<w:p><w:r><w:t>Anchor</w:t></w:r></w:p>')).pages[0]!;
  const first = bodyReviewAnchors(page);
  const published = { ...page, contentBox: { ...page.contentBox } };
  expect(bodyReviewAnchors(published)).toBe(first);
  const shifted = { ...page, contentBox: { ...page.contentBox, y: page.contentBox.y + 72 } };
  const later = { ...page, index: page.index + 1 };
  for (const changed of [shifted, later, { ...page, fragments: [] }]) {
    expect(bodyReviewAnchors(changed)).not.toBe(first);
    compare(changed);
    expect(bodyReviewAnchors(page)).toBe(first);
    expect(bodyReviewAnchors(published)).toBe(first);
  }
  compare(page);
});

test('compact body anchors preserve mixed paragraph span extents', () => {
  const page = lay(load('<w:p><w:r><w:t>AB</w:t></w:r></w:p>')).pages[0]!;
  const paragraph = paragraphFragmentsOf(page)[0]!;
  const line = paragraph.lines[0]!;
  const span = line.spans[0]!;
  const mixed = {
    ...paragraph,
    lines: [
      {
        ...line,
        spans: [
          { ...span, range: { ...span.range, end: 1 } },
          { ...span, range: { ...span.range, paragraphId: 'absorbed', end: 4 } },
        ],
      },
    ],
  };
  const changed = { ...page, fragments: [mixed] };
  compare(changed);
  const anchors = bodyReviewAnchors(changed);
  expect(anchors.has('absorbed')).toBe(true);
  expect(anchors.get(paragraph.paragraphId)!.lines![0]).not.toBe(mixed.lines[0]);
  expect(anchors.get(paragraph.paragraphId)!.lines![0]!.spans![0]).not.toBe(span);
  const custom = reviewAnchorIndex({ pages: [changed] }, () => [
    {
      paragraphId: 'custom',
      box: { y: 123 },
    },
  ]);
  expect([...custom.keys()]).toEqual(['custom']);
  expect(custom.get('custom')!.fragmentY).toBe(123);
});

test('a later column can hold the start and end of the comment range', () => {
  const fragment = (end: number, y: number) => ({
    paragraphId: 'columns',
    box: { y },
    lines: [{ range: { end }, box: { y } }],
  });
  const page = { index: 3, contentBox: { y: 1200 } };
  const anchors = reviewAnchorIndex({ pages: [page] }, () => [
    fragment(4, 420),
    fragment(18, 30),
    fragment(26, 12),
  ]);
  const position = (offset: number) => reviewPosition(anchors.get('columns')!, 'columns', offset);
  expect(position(3).y).toBe(1620);
  expect(position(4).y).toBe(1230);
  expect(position(18).y).toBe(1212);
  expect(position(26).y).toBe(1212);
});

test('a point at the end of a repeated table heading stays on its first page', () => {
  // tblHeader (CT_OnOff, ECMA-376 Part 1, 17.4.49) repeats the same source
  // range. Its later copies are not continuations of the paragraph.
  const pages = [0, 1, 2].map((index) => ({ index, contentBox: { y: 40 + index * 800 } }));
  const anchors = reviewAnchorIndex({ pages }, () => [
    {
      paragraphId: 'header',
      box: { y: 10 },
      lines: [{ range: { end: 6 }, box: { y: 10 } }],
    },
  ]);
  expect(reviewPosition(anchors.get('header')!, 'header', 6)).toEqual({ pageIndex: 0, y: 50 });
});

test('tracked width edits reuse unchanged body anchors without reading table rows', () => {
  const cell = '<w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc>';
  const part = load(
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
      '<w:tblGrid>' +
      '<w:gridCol w:w="1000"/>'.repeat(3) +
      '</w:tblGrid>' +
      '<w:tr><w:trPr><w:tblHeader/></w:trPr>' +
      cell.repeat(3) +
      '</w:tr>' +
      ('<w:tr>' + cell.repeat(3) + '</w:tr>').repeat(36) +
      '</w:tbl>'
  );
  const store = new TreeDocumentStore(part);
  const session = createLayoutSession();
  const cache = createParagraphLayoutCache();
  let layout = lay(part, 15, { session, cache });
  const id = paragraphFragmentsOf(layout.pages[0]!)[3]!.paragraphId;
  let reused = 0;
  for (const author of ['Alice', 'Bob', 'Carol']) {
    const before = layout;
    const previous = before.pages.map(bodyReviewAnchors);
    expect(
      store.transact((tx) =>
        tx.apply({
          op: 'insertText',
          paragraphId: id,
          offset: 0,
          text: 'WW',
          revision: { author, date: '2026-01-01T00:00:00Z' },
        })
      ).ok
    ).toBe(true);
    layout = lay(store.part, 15, { session, cache });
    const fresh = lay(store.part, 15);
    for (const [index, page] of layout.pages.entries()) {
      const known = bodyReviewAnchors(page);
      compare(page, fresh.pages[index]!);
      if (page !== before.pages[index] && known === previous[index]) {
        reused++;
        const table = page.fragments.find((block) => block.kind === 'table')!;
        const descriptor = Object.getOwnPropertyDescriptor(table, 'rows')!;
        Object.defineProperty(table, 'rows', {
          configurable: true,
          get() {
            throw Error('Unexpected rows read');
          },
        });
        try {
          expect(bodyReviewAnchors(page)).toBe(previous[index]);
        } finally {
          Object.defineProperty(table, 'rows', descriptor);
        }
      }
    }
  }
  expect(reused).toBeGreaterThan(0);
  expect(
    store.transact((tx) => tx.apply({ op: 'splitParagraph', paragraphId: id, offset: 2 })).ok
  ).toBe(true);
  const split = lay(store.part, 15, { session, cache });
  const fresh = lay(store.part, 15);
  for (const [index, page] of split.pages.entries()) compare(page, fresh.pages[index]!);
});

// The compact shape that the generic projection gives. The body pass must give
// exactly this shape, without the intermediate full-line map.
function genericCompact(page: PageRecord) {
  const result = new Map<string, unknown>();
  for (const [id, anchor] of reviewAnchorIndex({ pages: [page] }, paragraphFragmentsOf))
    result.set(id, {
      pageIndex: anchor.pageIndex,
      contentY: anchor.contentY,
      fragmentY: anchor.fragmentY,
      lines: anchor.lines!.map((line) =>
        line.spans?.some((span) => span.range.paragraphId !== id)
          ? {
              range: { end: line.range.end },
              box: { y: line.box.y },
              spans: line.spans.map((span) => ({
                range: { paragraphId: span.range.paragraphId, end: span.range.end },
              })),
            }
          : { range: { end: line.range.end }, box: { y: line.box.y } }
      ),
    });
  return result;
}

const words = 'alpha beta gamma delta epsilon zeta eta theta '.repeat(2);
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const ins = (id: number, text: string) =>
  `<w:ins w:id="${id}" w:author="A" w:date="2024-01-01T00:00:00Z">${run(text)}</w:ins>`;
const generated: Record<string, (i: number) => string> = {
  // ins (CT_RunTrackChange, ECMA-376 Part 1, 17.13.5.18)
  tracked: (i) => `<w:p>${run(words)}${ins(i, words)}${run(words)}</w:p>`,
  // bookmarkStart (CT_Bookmark, 17.13.6.2)
  bookmarks: (i) =>
    `<w:p><w:bookmarkStart w:id="${i}" w:name="b${i}"/>${run(words)}<w:bookmarkEnd w:id="${i}"/></w:p>`,
  // commentRangeStart (CT_MarkupRange, 17.13.4.4)
  sparse: (i) =>
    i % 9
      ? `<w:p>${run(words)}</w:p>`
      : `<w:p><w:commentRangeStart w:id="${i}"/>${run(words)}${ins(i, 'x')}<w:commentRangeEnd w:id="${i}"/></w:p>`,
  dense: (i) =>
    `<w:p><w:commentRangeStart w:id="${i}"/>${ins(i * 2, words)}` +
    `<w:del w:id="${i * 2 + 1}" w:author="A"><w:r><w:delText>${words}</w:delText></w:r></w:del>` +
    `${run(words)}<w:commentRangeEnd w:id="${i}"/></w:p>`,
  // A column break (br, CT_Br, 17.3.3.1) in two columns (cols, CT_Columns, 17.6.4).
  columns: () => `<w:p>${run(words)}<w:r><w:br w:type="column"/></w:r>${run(words)}</w:p>`,
};

test('generated review documents keep the exact compact anchors on every page', () => {
  for (const [kind, paragraph] of Object.entries(generated)) {
    let body = '';
    for (let i = 0; i < 30; i++) body += paragraph(i);
    if (kind === 'columns')
      body += '<w:p><w:pPr><w:sectPr><w:cols w:num="2"/></w:sectPr></w:pPr></w:p>';
    const layout = lay(load(body));
    expect(layout.pages.length).toBeGreaterThan(2);
    if (kind === 'columns') {
      expect(
        layout.pages.some((page) => {
          const ids = paragraphFragmentsOf(page).map((fragment) => fragment.paragraphId);
          return new Set(ids).size < ids.length;
        })
      ).toBe(true);
    }
    for (const page of layout.pages) {
      const fresh = { ...page, fragments: [...page.fragments] };
      expect(bodyReviewAnchors(fresh)).toEqual(genericCompact(page));
      compare(fresh, page);
    }
  }
});

test('a merged fragment keeps each member paragraph with its own span extents', () => {
  const page = lay(load(`<w:p>${run('AB')}</w:p>`)).pages[0]!;
  const paragraph = paragraphFragmentsOf(page)[0]!;
  const line = paragraph.lines[0]!;
  const span = line.spans[0]!;
  const member = (id: string, end: number) => ({
    ...span,
    range: { ...span.range, paragraphId: id, end },
  });
  const merged = {
    ...paragraph,
    lines: [
      { ...line, spans: [member(paragraph.paragraphId, 1), member('absorbed', 4)] },
      { ...line, spans: [member('absorbed', 7)] },
      { ...line, spans: [] },
    ],
  };
  const changed = { ...page, fragments: [merged, { ...merged, box: { ...merged.box, y: 90 } }] };
  expect(bodyReviewAnchors(changed)).toEqual(genericCompact(changed));
});

test('an ordinary body page reads each span once', () => {
  const page = lay(load(generated.tracked!(1) + generated.sparse!(0))).pages[0]!;
  let reads = 0;
  let spans = 0;
  const counted = (fragment: ReturnType<typeof paragraphFragmentsOf>[number]) => ({
    ...fragment,
    lines: fragment.lines.map((line) => {
      spans += line.spans.length;
      return {
        ...line,
        spans: new Proxy(line.spans, {
          get(target, key, receiver) {
            if (typeof key === 'string' && /^\d+$/.test(key)) reads++;
            return Reflect.get(target, key, receiver);
          },
        }),
      };
    }),
  });
  const fragments = page.fragments.map((block) =>
    block.kind === 'paragraph' ? counted(block) : block
  );
  bodyReviewAnchors({ ...page, fragments });
  expect(spans).toBeGreaterThan(0);
  expect(reads).toBe(spans);
});
