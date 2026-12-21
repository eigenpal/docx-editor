import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { paragraphFragmentsOf, type PageRecord } from '../semantic-records.ts';
import {
  createLeadingBreakReader,
  leadingBreakTextStarts,
  pastLeadingBreaks,
  paragraphStartPages,
} from '../paragraph-start-page.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { caretAt } from '../semantic-interaction.ts';
import { fullBreakReference } from './leading-break-reference.ts';

// ECMA-376 Part 1: w:p (CT_P, §17.3.1.22), w:br (CT_Br, §17.3.3.1),
// w:br/@w:type (ST_BrType, §17.18.4), w:cols (CT_Columns, §17.6.4).
const paragraph = (runs: string) => '<w:p><w:r>' + runs + '</w:r></w:p>';
const text = '<w:t>Body</w:t>';
const br = '<w:br w:type="page"/>';
const column = '<w:br w:type="column"/>';
const base = paragraph(text) + paragraph(br) + paragraph(br + text) + paragraph(text).repeat(100);
function layout(body: string) {
  const data = readOoxmlPart(
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
      body +
      '</w:body></w:document>',
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!data.ok) throw new Error(data.reason);
  return layoutSemanticDocument(data.part, 1, {
    measurer: createFixedMeasurer(6, 14),
    geometry: { width: 200, height: 100, margin: { left: 10, right: 10, top: 10, bottom: 10 } },
  }).pages;
}

function check(pages: readonly PageRecord[]) {
  const reference = fullBreakReference(pages);
  const fragments = pages.flatMap((page) => paragraphFragmentsOf(page));
  const points = fragments.flatMap((fragment) =>
    [0, fragment.range.start, fragment.range.end].map((offset) => ({
      paragraphId: fragment.paragraphId,
      offset,
    }))
  );
  points.push({ paragraphId: 'missing', offset: 0 });
  for (const fullFirst of [true, false]) {
    const fresh = [...pages];
    const starts = fullFirst ? leadingBreakTextStarts(fresh) : undefined;
    for (const at of points) expect(pastLeadingBreaks(fresh, at)).toEqual(reference.point(at));
    const complete = leadingBreakTextStarts(fresh);
    expect([...complete]).toEqual([...reference.starts]);
    expect(leadingBreakTextStarts(fresh)).toBe(starts ?? complete);
    for (const at of [...points].reverse())
      expect(pastLeadingBreaks(fresh, at)).toEqual(reference.point(at));
    const assignments = paragraphStartPages(fresh);
    expect([...assignments.keys()]).toEqual([...reference.firstPages.keys()]);
    for (const [id, page] of reference.firstPages) expect(assignments.get(id)).toBe(page);
    const wanted = new Set([...reference.firstPages.keys()].filter((_, i) => i % 2));
    expect([...paragraphStartPages(fresh, wanted).keys()]).toEqual([...wanted]);
  }
}

test('complete maps and point reads match the original walks with leading, consecutive and final breaks', () => {
  const pages = layout(base + paragraph(br + br + text) + paragraph(br));
  check(pages);
  check(pages.slice(0, 1));
  check(pages.slice(0, 2));
  check([]);
  check(
    layout(
      paragraph(column + text) +
        paragraph(column + column + text) +
        '<w:sectPr><w:cols w:num="2"/></w:sectPr>'
    )
  );
});

test('column tails skip no authored empty lines or terminal breaks', () => {
  for (const between of [
    '',
    '<w:p/>',
    paragraph('<w:br/>'),
    paragraph('<w:t xml:space="preserve"> </w:t>'),
  ]) {
    const pages = layout(paragraph(text) + paragraph(column) + between + paragraph(column + text));
    const ids = [
      ...new Set(pages.flatMap((p) => paragraphFragmentsOf(p).map((f) => f.paragraphId))),
    ];
    expect(pastLeadingBreaks(pages, { paragraphId: ids[1]!, offset: 0 })).toEqual({
      paragraphId: ids[2]!,
      offset: between ? 0 : 1,
    });
    check(pages);
    const batch = createLeadingBreakReader(0).batch(pages);
    expect(batch({ paragraphId: ids[1]!, offset: 0 })).toEqual({
      paragraphId: ids[2]!,
      offset: between ? 0 : 1,
    });
  }
  check(layout(paragraph(text) + paragraph(column)));
});

test('split cells and repeated table headers do not add destinations', () => {
  // ECMA-376 Part 1: w:tbl (CT_Tbl, §17.4.37), w:tblHeader (CT_OnOff, §17.4.49).
  // w:tblPr (CT_TblPr, §17.4.59), w:tblGrid (CT_TblGrid, §17.4.48), w:gridCol (CT_TblGridCol, §17.4.16).
  const cell = (runs: string) => '<w:tc>' + paragraph(runs) + '</w:tc>';
  const header = '<w:tr><w:trPr><w:tblHeader/></w:trPr>' + cell(text).repeat(2) + '</w:tr>';
  const row = '<w:tr>' + cell('<w:t>' + 'wrapped '.repeat(50) + '</w:t>') + cell(text) + '</w:tr>';
  const pages = layout(
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1700"/><w:gridCol w:w="1700"/></w:tblGrid>' +
      header +
      row.repeat(6) +
      '</w:tbl>' +
      paragraph(br + text)
  );
  expect(
    pages.some(
      (page) => paragraphFragmentsOf(page, true).length > paragraphFragmentsOf(page).length
    )
  ).toBe(true);
  expect(
    pages.some((page) =>
      paragraphFragmentsOf(page).some((f) => f.fragmentIndex > 0 && !f.paragraphEnd)
    )
  ).toBe(true);
  check(pages);
});

test('an unfinished break can move past another cell before its text appears', () => {
  const pages = layout(base);
  const first = paragraphFragmentsOf(pages[1]!)[0]!;
  const other = paragraphFragmentsOf(pages[0]!)[0]!;
  const last = paragraphFragmentsOf(pages[2]!)[0]!;
  expect(first.paragraphEnd).toBeUndefined();
  expect(first.paragraphId).toBe(last.paragraphId);
  const list = [first, other, last].map((fragment, index) => ({
    ...pages[index]!,
    fragments: [fragment],
  }));
  check(list);
  check(list.slice(0, 2));
});

test('a replacement list with the same paragraph IDs resolves its own breaks', () => {
  const a = layout(paragraph(text) + paragraph(br + text));
  const b = layout(paragraph(text) + paragraph(text));
  const paragraphId = paragraphFragmentsOf(a[1]!)[0]!.paragraphId;
  expect(paragraphFragmentsOf(b[0]!)[1]!.paragraphId).toBe(paragraphId);
  const at = { paragraphId, offset: 0 };
  for (const pages of [a, b, a, b]) {
    expect(pastLeadingBreaks(pages, at).offset).toBe(pages === a ? 1 : 0);
    expect(leadingBreakTextStarts(pages).has(paragraphId)).toBe(pages === a);
  }
});

test('read limits: full enumeration and point reads share one pass in either order', () => {
  const original = layout(base);
  const front = paragraphFragmentsOf(original[0]!)[0]!.paragraphId;
  const breakOnly = paragraphFragmentsOf(original[0]!)[1]!.paragraphId;
  const heading = paragraphFragmentsOf(original[2]!)[0]!.paragraphId;
  for (const fullFirst of [true, false]) {
    const reads = original.map(() => 0);
    const pages = original.map((page, i) => ({
      ...page,
      get fragments() {
        reads[i]!++;
        return page.fragments;
      },
    }));
    const all = fullFirst ? leadingBreakTextStarts(pages) : undefined;
    expect(pastLeadingBreaks(pages, { paragraphId: front, offset: 0 })).toEqual({
      paragraphId: front,
      offset: 0,
    });
    if (!fullFirst) expect(reads).toEqual(original.map((_, index) => Number(index === 0)));
    const jump = () => pastLeadingBreaks(pages, { paragraphId: breakOnly, offset: 0 });
    expect(jump()).toEqual({ paragraphId: heading, offset: 1 });
    expect(jump()).toEqual({ paragraphId: heading, offset: 1 });
    if (!fullFirst) expect(reads).toEqual(original.map((_, index) => Number(index < 3)));
    const complete = leadingBreakTextStarts(pages);
    expect(complete.get(heading)).toEqual({ fragmentIndex: 1, offset: 1 });
    expect(leadingBreakTextStarts(pages)).toBe(all ?? complete);
    expect(jump()).toEqual({ paragraphId: heading, offset: 1 });
    expect(reads).toEqual(original.map(() => 1));
  }
});

test('forget completed IDs before overflow and never reuse a partial map', () => {
  const original = layout(base);
  const reference = fullBreakReference(original);
  const points = original.flatMap((p) =>
    paragraphFragmentsOf(p).map((f) => ({ paragraphId: f.paragraphId, offset: 0 }))
  );
  for (const limit of [0, 1, 2, 4, 100]) {
    const reader = createLeadingBreakReader(limit);
    let visits = 0;
    const pages = original.map((page) => ({
      ...page,
      get fragments() {
        visits++;
        return page.fragments;
      },
    }));
    for (const point of [...points, ...points.slice().reverse()]) {
      expect(reader.point(pages, point)).toEqual(reference.point(point));
    }
    const starts = reader.all(pages);
    expect([...starts]).toEqual([...reference.starts]);
    expect(reader.all(pages)).toBe(starts);
    expect(reader.retentionFallbacks).toBe(limit < 2 ? 1 : 0);
    if (limit >= 2) expect(visits).toBe(pages.length);
    else expect(visits).toBeGreaterThan(pages.length);
  }
});

test('keep a published map by identity while its caller holds it across cursor eviction', () => {
  const original = layout(base);
  const reader = createLeadingBreakReader();
  let visits = 0;
  const pages = original.map((page) => ({
    ...page,
    get fragments() {
      visits++;
      return page.fragments;
    },
  }));
  const held = reader.all(pages);
  for (let i = 0; i < 5; i++) reader.all([...original]);
  expect(reader.all(pages)).toBe(held);
  expect(visits).toBe(pages.length);
  const at = { paragraphId: paragraphFragmentsOf(original[0]!)[1]!.paragraphId, offset: 0 };
  expect(reader.point(pages, at)).toEqual(fullBreakReference(original).point(at));
  expect(visits).toBe(pages.length + 3);
  expect(reader.all(pages)).toBe(held);
});

test('a live page list cannot pin an oversized answer and a partial cursor cannot pin a closed layout', async () => {
  const original = layout(base);
  const reader = createLeadingBreakReader(1);
  function oversize() {
    return new WeakRef(reader.all(original));
  }
  function partial() {
    const pages = [...original];
    reader.point(pages, {
      paragraphId: paragraphFragmentsOf(pages[0]!)[0]!.paragraphId,
      offset: 0,
    });
    return new WeakRef(pages);
  }
  const map = oversize(),
    pages = partial();
  expect(reader.retentionFallbacks).toBe(1);
  for (let i = 0; i < 3; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    Bun.gc(true);
  }
  expect(pages.deref()).toBeUndefined();
  expect(map.deref()).toBeUndefined();
  expect([...reader.all(original)]).toEqual([...fullBreakReference(original).starts]);
});

test('an empty request for start pages does not visit the layout', () => {
  const pages = layout(base).map((page) => ({
    ...page,
    get fragments(): never {
      throw new Error('unexpected scan');
    },
  }));
  expect(paragraphStartPages(pages, new Set()).size).toBe(0);
});

test('read limits: known destinations survive eviction of completed IDs', () => {
  for (const breakOnly of [false, true]) {
    const raw = layout(
      (breakOnly ? paragraph(br) + paragraph(text) : paragraph(br + text)).repeat(4)
    );
    const reader = createLeadingBreakReader(4);
    let visits = 0;
    const pages = raw.map((page) => ({
      ...page,
      get fragments() {
        visits++;
        return page.fragments;
      },
    }));
    const fragment = breakOnly
      ? paragraphFragmentsOf(raw[1]!)[1]!
      : paragraphFragmentsOf(raw[2]!)[0]!;
    const at = { paragraphId: fragment.paragraphId, offset: 0 };
    const expected = fullBreakReference(raw).point(at);
    expect(expected).not.toEqual(at);
    expect(reader.point(pages, at)).toEqual(expected);
    expect(visits).toBe(3);
    expect(reader.point(pages, at)).toEqual(expected);
    expect(visits).toBe(3);
    expect(reader.retentionFallbacks).toBe(0);
  }
});

test('read limits: export visits each page once per batch after cursor overflow', () => {
  const raw = layout(paragraph(br + text).repeat(12));
  const reference = fullBreakReference(raw);
  const reader = createLeadingBreakReader(2);
  const visits = raw.map(() => 0);
  const pages = raw.map((page, i) => ({
    ...page,
    get fragments() {
      visits[i]!++;
      return page.fragments;
    },
  }));
  const points = [...reference.starts.keys()].map((paragraphId) => ({ paragraphId, offset: 0 }));
  expect(points).toHaveLength(12);
  for (const pass of [1, 2]) {
    const resolve = reader.batch(pages);
    for (const at of [...points, ...points.slice().reverse()])
      expect(resolve(at)).toEqual(reference.point(at));
    expect(visits).toEqual(raw.map(() => pass));
    expect(reader.retentionFallbacks).toBe(1);
  }
});

// PAGEREF (§17.16.5.45) in w:fldSimple (CT_SimpleField, §17.16.19)
// names a mark after a w:br (CT_Br, §17.3.3.1). A column break and a
// legacy split page break place the mark on the second page.
test('a bookmark after a break keeps the page that holds its caret', () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  function parse(name: string, xml: string) {
    const read = readOoxmlPart(xml, {
      name: '/word/' + name + '.xml',
      contentType: 'application/xml',
    });
    if (!read.ok) throw new Error(read.reason);
    return read.part;
  }
  const settings = parse(
    'settings',
    `<w:settings xmlns:w="${W}"><w:compat><w:splitPgBreakAndParaMark/></w:compat></w:settings>`
  );
  for (const kind of ['page', 'column']) {
    const doc = parse(
      'document',
      `<w:document xmlns:w="${W}"><w:body>` +
        '<w:p><w:r><w:t xml:space="preserve">page </w:t></w:r><w:fldSimple w:instr=" PAGEREF target "/></w:p>' +
        `<w:p><w:r><w:br w:type="${kind}"/></w:r><w:bookmarkStart w:id="1" w:name="target"/><w:bookmarkEnd w:id="1"/></w:p>` +
        paragraph(text) +
        '</w:body></w:document>'
    );
    const layout = layoutSemanticDocument(doc, 1, {
      measurer: createFixedMeasurer(6, 14),
      ...(kind === 'page'
        ? { styleCascade: buildStyleCascadeTable(null, undefined, settings.root) }
        : {}),
    });
    const pages = layout.pages;
    const first = paragraphFragmentsOf(pages[0]!);
    const paragraphId = first[1]!.paragraphId;
    const mark = { paragraphId, offset: 1 };
    expect(caretAt(layout, mark)?.pageIndex).toBe(1);
    expect(paragraphStartPages(pages).get(paragraphId)).toBe(pages[1]!);
    expect(first[0]!.lines[0]!.spans.map((s) => s.text).join('')).toBe('page 2');
    expect(pastLeadingBreaks(pages, mark)).toEqual(mark);
    const batch = createLeadingBreakReader(0).batch(pages);
    expect(batch(mark)).toEqual(mark);
    check(pages);
  }
});
