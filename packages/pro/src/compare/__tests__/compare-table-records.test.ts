/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// A reject restores the formatting of a table row, and of a table with alignment or grid
// history, as one decision. Each compared table must reject to the original's properties.
import { expect, test } from 'bun:test';
import { strFromU8, unzipSync } from 'fflate';
import { applyTreeOp, readOoxmlPackage, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { buildDocx } from '../../../../../scripts/compare-corpus/docx-builder.ts';
import { p, table } from '../../../../../scripts/compare-corpus/xml.ts';
import { compareDocuments } from '../index.ts';

const DATE = new Date('2026-01-10T12:00:00Z');
const docx = (body: string) => buildDocx({ body });

/** The table XML, without empty property containers (they state nothing). */
const tableOf = (xml: string) =>
  xml
    .slice(xml.indexOf('<w:tbl>'), xml.indexOf('</w:tbl>') + 8)
    .replace(/<w:(trPr|tcPr|tblPrEx)\/>/g, '')
    .replace(/<w:pPr><w:rPr\/><\/w:pPr>/g, '');

function mainXml(bytes: Uint8Array): string {
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  return serializeOoxmlPart(read.package.parts.get(read.package.mainDocumentPart)!);
}

function rejectedTable(base: Uint8Array, revised: Uint8Array): { out: string; rejected: string } {
  const result = compareDocuments(base, revised, { authorName: 'Test', date: DATE });
  if (!result.ok) throw new Error(result.message);
  const read = readOoxmlPackage(result.bytes);
  if (!read.ok) throw new Error(read.reason);
  const part = read.package.parts.get(read.package.mainDocumentPart)!;
  const rejected = applyTreeOp(part, { op: 'rejectAllRevisions' });
  if (!rejected.ok) throw new Error(rejected.reason);
  return {
    out: strFromU8(unzipSync(result.bytes)['word/document.xml']!),
    rejected: tableOf(serializeOoxmlPart(rejected.part)),
  };
}

test('a compared table with no properties keeps its required properties element', () => {
  const bare = (text: string) =>
    docx(
      `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${p(text)}</w:tc></w:tr></w:tbl>${p('After.')}`
    );
  const { out, rejected } = rejectedTable(bare('Cell text'), bare('Other text'));
  // Without it the table reads with legacy defaults: other margins and an automatic width.
  expect(out).toMatch(/<w:tbl><w:tblPr\/><w:tblGrid>/);
  expect(rejected).toMatch(/<w:tbl><w:tblPr\/><w:tblGrid>/);
});

test('a compared cell keeps one properties element', () => {
  const { out } = rejectedTable(docx(table([['a', 'b']])), docx(table([['a', 'B']])));
  expect(out.match(/<w:tc>/g)?.length).toBe(2);
  expect(out.match(/<w:tc><w:tcPr>/g)?.length).toBe(2);
  expect(out).not.toMatch(/<\/w:tcPr><w:tcPr>/);
});

const cases: readonly [string, string, string][] = [
  [
    'row height added',
    table([['a', 'b']]),
    table([['a', 'b']], { trPr: () => '<w:trHeight w:val="800"/>' }),
  ],
  [
    'one cell aligned',
    table([['a', 'b', 'c']]),
    table([['a', { text: 'b', tcPr: '<w:vAlign w:val="center"/>' }, 'c']]),
  ],
  ['table centered', table([['a', 'b']]), table([['a', 'b']], { tblPr: '<w:jc w:val="center"/>' })],
  [
    'table centered and a row deleted',
    table([['a'], ['b'], ['c']]),
    table([['a'], ['c']], { tblPr: '<w:jc w:val="center"/>' }),
  ],
];

for (const [name, before, after] of cases) {
  test(`a reject restores the original table: ${name}`, () => {
    const base = docx(before);
    expect(rejectedTable(base, docx(after)).rejected).toBe(tableOf(mainXml(base)));
  });
}

test('a reject restores the original grid', () => {
  const grid = (widths: number[]) =>
    `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid>${widths
      .map((w) => `<w:gridCol w:w="${w}"/>`)
      .join(
        ''
      )}</w:tblGrid><w:tr><w:tc>${p('a')}</w:tc><w:tc>${p('b')}</w:tc></w:tr></w:tbl>${p('')}`;
  const base = docx(grid([4680, 4680]));
  expect(rejectedTable(base, docx(grid([2000, 7360]))).rejected).toBe(tableOf(mainXml(base)));
});

test('markup around rows and cells stays in a compared table', () => {
  const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;
  const markup = (text: string) =>
    docx(
      `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/>` +
        `<w:gridCol w:w="4000"/></w:tblGrid><w:bookmarkStart w:id="7" w:name="RowMark"/>` +
        `<w:tr><w:bookmarkStart w:id="8" w:name="CellMark"/>${cell('a')}<w:bookmarkEnd w:id="8"/>` +
        `${cell(text)}</w:tr><w:bookmarkEnd w:id="7"/><w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr>` +
        `<w:sdtContent><w:tr>${cell('')}${cell('')}</w:tr></w:sdtContent></w:sdt></w:tbl>${p('')}`
    );
  const base = markup('b');
  const { out, rejected } = rejectedTable(base, markup('b2'));
  expect(rejected).toBe(tableOf(mainXml(base)));
  expect(out.match(/<w:bookmarkStart\b/g)?.length).toBe(2);
  expect(out).toContain('<w:sdt>');
});

test('range markers between rows keep their order with other markup there', () => {
  const cell = (text: string) => `<w:tc>${p(text)}</w:tc>`;
  const markup = (text: string) =>
    docx(
      `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/>` +
        `</w:tblGrid><w:bookmarkStart w:id="7" w:name="RowMark"/><w:tr>${cell(text)}</w:tr>` +
        `<w:sdt><w:sdtPr><w:id w:val="5"/></w:sdtPr><w:sdtContent><w:tr>${cell('')}</w:tr>` +
        `</w:sdtContent></w:sdt><w:bookmarkEnd w:id="7"/></w:tbl>${p('')}`
    );
  const base = markup('b');
  const { rejected } = rejectedTable(base, markup('b2'));
  expect(rejected).toBe(tableOf(mainXml(base)));
});

test('range markers between rows of either table stay paired; other markup is refused', () => {
  const table = (extra: string, end = '') =>
    docx(
      `<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${extra}` +
        `<w:tr><w:tc>${p('a')}</w:tc></w:tr>${end}</w:tbl>${p('')}`
    );
  // The revised document's bookmarks are not kept, as in paragraphs; the original's are.
  const added = compareDocuments(
    table(''),
    table('<w:bookmarkStart w:id="1" w:name="New"/>', '<w:bookmarkEnd w:id="1"/>'),
    { authorName: 'Test', date: DATE }
  );
  if (!added.ok) throw new Error(added.message);
  expect(mainXml(added.bytes)).not.toContain('bookmarkStart');
  const kept = compareDocuments(
    table('<w:bookmarkStart w:id="1" w:name="Old"/>', '<w:bookmarkEnd w:id="1"/>'),
    table(''),
    { authorName: 'Test', date: DATE }
  );
  if (!kept.ok) throw new Error(kept.message);
  const xml = mainXml(kept.bytes);
  expect(xml).toContain('w:name="Old"');
  expect(xml).toContain('<w:bookmarkEnd w:id="1"/>');
  // A content control around a row has no tracked form.
  const control = compareDocuments(
    table(''),
    table(`<w:sdt><w:sdtContent><w:tr><w:tc>${p('b')}</w:tc></w:tr></w:sdtContent></w:sdt>`),
    { authorName: 'Test', date: DATE }
  );
  expect(control.ok ? '' : control.code).toBe('unsupportedContent');
});

test('a row exception only the original has is recorded; a reject restores it', () => {
  const row = (exception: string, text: string) =>
    `<w:tr>${exception}<w:tc>${p(text)}</w:tc></w:tr>`;
  const margins =
    '<w:tblPrEx><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPrEx>';
  const doc = (exception: string) =>
    docx(
      `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>${row('', 'First')}${row(exception, 'Second')}</w:tbl>${p('After.')}`
    );
  const { out, rejected } = rejectedTable(doc(margins), doc(''));
  expect(out).toContain('<w:tblPrExChange');
  expect(rejected).toContain('<w:tr><w:tblPrEx><w:tblCellMar><w:top w:type="dxa" w:w="0"/>');
  expect(rejected).not.toContain('tblPrExChange');
});

/** The output's main story, and the same story with all revisions accepted and rejected. */
function decidedViews(
  base: Parameters<typeof buildDocx>[0],
  revised: Parameters<typeof buildDocx>[0]
) {
  const result = compareDocuments(buildDocx(base), buildDocx(revised), {
    authorName: 'Test',
    date: DATE,
  });
  if (!result.ok) throw new Error(result.message);
  const read = readOoxmlPackage(result.bytes);
  if (!read.ok) throw new Error(read.reason);
  const part = read.package.parts.get(read.package.mainDocumentPart)!;
  const decided = (op: 'acceptAllRevisions' | 'rejectAllRevisions') => {
    const next = applyTreeOp(part, { op });
    if (!next.ok) throw new Error(next.reason);
    return serializeOoxmlPart(next.part);
  };
  return [serializeOoxmlPart(part), decided('acceptAllRevisions'), decided('rejectAllRevisions')];
}

const markerIds = (xml: string, kind: string) =>
  [...xml.matchAll(new RegExp(`<w:${kind}\\b[^>]*\\bw:id="([^"]+)"`, 'g'))]
    .map((match) => match[1]!)
    .sort();

/** Each range start has its end in the output and in both decided views. */
function expectPairedViews(
  views: readonly string[],
  kept: { bookmark?: string; comment?: string }
) {
  for (const xml of views) {
    expect(markerIds(xml, 'bookmarkEnd')).toEqual(markerIds(xml, 'bookmarkStart'));
    expect(markerIds(xml, 'commentRangeEnd')).toEqual(markerIds(xml, 'commentRangeStart'));
    // Each comment range keeps its reference: the comment stays anchored.
    expect(markerIds(xml, 'commentReference')).toEqual(markerIds(xml, 'commentRangeStart'));
    if (kept.bookmark) expect(markerIds(xml, 'bookmarkStart')).toEqual([kept.bookmark]);
    if (kept.comment) expect(markerIds(xml, 'commentRangeStart')).toEqual([kept.comment]);
  }
}

/** Whether the range with `id` covers `text` in `xml`. */
const covers = (xml: string, kind: 'comment' | 'bookmark', id: string, text: string) => {
  const [start, end] =
    kind === 'comment'
      ? ['commentRangeStart', 'commentRangeEnd']
      : ['bookmarkStart', 'bookmarkEnd'];
  const from = xml.search(new RegExp(`<w:${start}\\b[^>]*\\bw:id="${id}"`));
  const to = xml.search(new RegExp(`<w:${end}\\b[^>]*\\bw:id="${id}"`));
  const at = xml.indexOf(`>${text}</w:t>`);
  return from >= 0 && from < at && at < to;
};

const grid = '<w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>';
const tableRow = (text: string, inCell = '', betweenCells = '') =>
  `<w:tr>${betweenCells}<w:tc><w:p>${inCell}<w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`;
/** A row whose text the comment `id` ends after, with the comment's reference. */
const rowEndingComment = (text: string, id: number) =>
  `<w:tr><w:tc><w:p><w:r><w:t>${text}</w:t></w:r><w:commentRangeEnd w:id="${id}"/>` +
  `<w:r><w:commentReference w:id="${id}"/></w:r></w:p></w:tc></w:tr>`;

test('a bookmark that ends in a row the revised table removes stays paired', () => {
  const views = decidedViews(
    {
      body:
        `<w:tbl>${grid}${tableRow('A')}<w:bookmarkStart w:id="7" w:name="target"/>` +
        `${tableRow('B', '<w:bookmarkEnd w:id="7"/>')}${tableRow('C')}</w:tbl>${p('After')}`,
    },
    { body: `<w:tbl>${grid}${tableRow('A')}${tableRow('C')}</w:tbl>${p('After')}` }
  );
  expectPairedViews(views, { bookmark: '7' });
});

test('a comment that starts between the cells of a row the revised table removes stays paired', () => {
  const views = decidedViews(
    {
      body:
        `<w:tbl>${grid}${tableRow('A')}${tableRow('B', '', '<w:commentRangeStart w:id="2"/>')}</w:tbl>` +
        `<w:p><w:r><w:t>After</w:t></w:r><w:commentRangeEnd w:id="2"/>` +
        `<w:r><w:commentReference w:id="2"/></w:r></w:p>`,
      comments: [{ id: 2, author: 'Reviewer', text: 'A remark.' }],
    },
    { body: `<w:tbl>${grid}${tableRow('A')}</w:tbl>${p('After')}` }
  );
  expectPairedViews(views, { comment: '2' });
});

test('a comment that ends in a row the revised table removes keeps the row on reject', () => {
  const views = decidedViews(
    {
      body:
        `<w:p><w:commentRangeStart w:id="3"/><w:r><w:t>Pre</w:t></w:r></w:p>` +
        `<w:tbl>${grid}${tableRow('A')}${rowEndingComment('B', 3)}</w:tbl>${p('After')}`,
      comments: [{ id: 3, author: 'Reviewer', text: 'A remark.' }],
    },
    { body: `${p('Pre')}<w:tbl>${grid}${tableRow('A')}</w:tbl>${p('After')}` }
  );
  expectPairedViews(views, { comment: '3' });
  // The reject view is the original: the comment covers the removed row again.
  expect(covers(views[2]!, 'comment', '3', 'B')).toBe(true);
  expect(covers(views[2]!, 'comment', '3', 'A')).toBe(true);
});

test('a comment that ends in a table the revised document removes keeps the table on reject', () => {
  const views = decidedViews(
    {
      body:
        `<w:p><w:commentRangeStart w:id="6"/><w:r><w:t>Pre</w:t></w:r></w:p>` +
        `<w:tbl>${grid}${rowEndingComment('A', 6)}</w:tbl>${p('After')}`,
      comments: [{ id: 6, author: 'Reviewer', text: 'A remark.' }],
    },
    { body: `${p('Pre')}${p('After')}` }
  );
  expectPairedViews(views, { comment: '6' });
  expect(covers(views[2]!, 'comment', '6', 'A')).toBe(true);
});

test('a comment that the revised document starts in an inserted row stays paired on reject', () => {
  const views = decidedViews(
    { body: `<w:tbl>${grid}${tableRow('A')}</w:tbl>${p('After')}` },
    {
      body:
        `<w:tbl>${grid}${tableRow('A')}${tableRow('New', '<w:commentRangeStart w:id="0"/>')}</w:tbl>` +
        `<w:p><w:r><w:t>After</w:t></w:r><w:commentRangeEnd w:id="0"/>` +
        `<w:r><w:commentReference w:id="0"/></w:r></w:p>`,
      comments: [{ id: 0, author: 'Reviewer', text: 'A remark.' }],
    }
  );
  // The revised comment keeps one start, one end, and one reference in every view.
  for (const xml of views) {
    expect(markerIds(xml, 'commentRangeStart')).toHaveLength(1);
    expect(markerIds(xml, 'commentRangeEnd')).toEqual(markerIds(xml, 'commentRangeStart'));
    expect(markerIds(xml, 'commentReference')).toEqual(markerIds(xml, 'commentRangeStart'));
  }
  const id = markerIds(views[1]!, 'commentRangeStart')[0]!;
  expect(covers(views[1]!, 'comment', id, 'New')).toBe(true);
});

test('a bookmark that ends in a table the revised document removes stays paired', () => {
  const views = decidedViews(
    {
      body:
        `<w:p><w:bookmarkStart w:id="4" w:name="target"/><w:r><w:t>Before</w:t></w:r></w:p>` +
        `<w:tbl>${grid}${tableRow('A', '<w:bookmarkEnd w:id="4"/>')}</w:tbl>${p('After')}`,
    },
    { body: `${p('Before')}${p('After')}` }
  );
  expectPairedViews(views, { bookmark: '4' });
});

test('a bookmark that a removed row holds whole goes with the row', () => {
  const views = decidedViews(
    {
      body:
        `<w:tbl>${grid}${tableRow('A')}` +
        `${tableRow('B', '<w:bookmarkStart w:id="5" w:name="inner"/><w:bookmarkEnd w:id="5"/>')}</w:tbl>${p('After')}`,
    },
    { body: `<w:tbl>${grid}${tableRow('A')}</w:tbl>${p('After')}` }
  );
  expectPairedViews(views, {});
  expect(markerIds(views[1]!, 'bookmarkStart')).toEqual([]);
  expect(markerIds(views[2]!, 'bookmarkStart')).toEqual(['5']);
});

// A comment reference (`w:commentReference`, ECMA-376 Part 1 17.13.4.5) that leaves a removed
// or added row or table goes after its range end (`w:commentRangeEnd`, 17.13.4.3).
const commentStart = (id: number) => `<w:commentRangeStart w:id="${id}"/>`;
const remark = (id: number) => ({ id, author: 'Reviewer', text: 'A remark.' });
const rows = (...items: string[]) => `<w:tbl>${grid}${items.join('')}</w:tbl>`;
const para = (text: string, before = '') => `<w:p>${before}<w:r><w:t>${text}</w:t></w:r></w:p>`;

/** Each comment range keeps its end and reference, and each reference follows its end. */
function expectAnchored(views: readonly string[], id: string) {
  expectPairedViews(views, { comment: id });
  for (const xml of views) {
    const end = xml.search(new RegExp(`<w:commentRangeEnd\\b[^>]*\\bw:id="${id}"`));
    const reference = xml.search(new RegExp(`<w:commentReference\\b[^>]*\\bw:id="${id}"`));
    expect(reference).toBeGreaterThan(end);
  }
}

test('a reference that leaves a removed row goes to the next kept row, after its range end', () => {
  const views = decidedViews(
    {
      body:
        para('Pre', commentStart(3)) +
        rows(tableRow('A'), rowEndingComment('Gone', 3), tableRow('C')) +
        p('After'),
      comments: [remark(3)],
    },
    { body: `${p('Pre')}${rows(tableRow('A'), tableRow('C'))}${p('After')}` }
  );
  expectAnchored(views, '3');
  expect(covers(views[1]!, 'comment', '3', 'A')).toBe(true);
  expect(covers(views[1]!, 'comment', '3', 'C')).toBe(false);
  expect(covers(views[2]!, 'comment', '3', 'Gone')).toBe(true);
  expect(covers(views[2]!, 'comment', '3', 'C')).toBe(false);
});

test('a reference that leaves a row the revised document adds goes after its range end', () => {
  const views = decidedViews(
    { body: `${p('Pre')}${rows(tableRow('A'), tableRow('C'))}${p('After')}` },
    {
      body:
        para('Pre', commentStart(0)) +
        rows(tableRow('A'), rowEndingComment('New', 0), tableRow('C')) +
        p('After'),
      comments: [remark(0)],
    }
  );
  const id = markerIds(views[1]!, 'commentRangeStart')[0]!;
  expectAnchored(views, id);
  expect(covers(views[1]!, 'comment', id, 'New')).toBe(true);
  expect(covers(views[1]!, 'comment', id, 'C')).toBe(false);
});

// With no kept row after the row, the paragraph after the table takes the reference. The kept
// row before it would put the reference before its range end.
test('a reference that leaves a removed last row goes to the paragraph after the table', () => {
  const views = decidedViews(
    {
      body:
        para('Pre', commentStart(3)) + rows(tableRow('A'), rowEndingComment('B', 3)) + p('After'),
      comments: [remark(3)],
    },
    { body: `${p('Pre')}${rows(tableRow('A'))}${p('After')}` }
  );
  expectAnchored(views, '3');
  expect(covers(views[1]!, 'comment', '3', 'A')).toBe(true);
  expect(covers(views[2]!, 'comment', '3', 'B')).toBe(true);
  expect(covers(views[2]!, 'comment', '3', 'After')).toBe(false);
});

test('a reference that leaves an added last row goes to the paragraph after the table', () => {
  const views = decidedViews(
    { body: `${p('Pre')}${rows(tableRow('A'))}${p('After')}` },
    {
      body:
        para('Pre', commentStart(0)) + rows(tableRow('A'), rowEndingComment('B', 0)) + p('After'),
      comments: [remark(0)],
    }
  );
  const id = markerIds(views[1]!, 'commentRangeStart')[0]!;
  expectAnchored(views, id);
  expect(covers(views[1]!, 'comment', id, 'B')).toBe(true);
  expect(covers(views[1]!, 'comment', id, 'After')).toBe(false);
});

test('a comment that ends in a removed row of a nested table stays anchored', () => {
  const nested = (...inner: string[]) =>
    rows(`<w:tr><w:tc>${p('X')}${rows(...inner)}${p('Y')}</w:tc></w:tr>`);
  const views = decidedViews(
    {
      body:
        para('Pre', commentStart(3)) +
        nested(tableRow('In'), rowEndingComment('Gone', 3)) +
        p('After'),
      comments: [remark(3)],
    },
    { body: `${p('Pre')}${nested(tableRow('In'))}${p('After')}` }
  );
  expectPairedViews(views, { comment: '3' });
  expect(covers(views[1]!, 'comment', '3', 'In')).toBe(true);
  expect(covers(views[2]!, 'comment', '3', 'Gone')).toBe(true);
  expect(covers(views[2]!, 'comment', '3', 'Y')).toBe(false);
});

test('a comment that ends in a nested table removed from a kept cell stays anchored', () => {
  const cell = (inner: string) => rows(`<w:tr><w:tc>${p('X')}${inner}${p('Y')}</w:tc></w:tr>`);
  const views = decidedViews(
    {
      body: `${para('Pre', commentStart(3))}${cell(rows(rowEndingComment('Gone', 3)))}${p('After')}`,
      comments: [remark(3)],
    },
    { body: `${p('Pre')}${cell('')}${p('After')}` }
  );
  // The cell's next paragraph takes the reference.
  expectAnchored(views, '3');
  expect(covers(views[1]!, 'comment', '3', 'X')).toBe(true);
  expect(covers(views[1]!, 'comment', '3', 'Y')).toBe(false);
  expect(covers(views[2]!, 'comment', '3', 'Gone')).toBe(true);
});

test('a block content control that ends in a removed table hands the reference on', () => {
  // `w:sdtContent` (17.5.2.34) can end in a table: the paragraph after the control takes it.
  const control = (inner: string) =>
    `<w:sdt><w:sdtPr><w:alias w:val="Box"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`;
  const views = decidedViews(
    {
      body: `${para('Pre', commentStart(3))}${control(p('In') + rows(rowEndingComment('Gone', 3)))}${p('After')}`,
      comments: [remark(3)],
    },
    { body: `${p('Pre')}${control(p('In'))}${p('After')}` }
  );
  expectAnchored(views, '3');
  expect(covers(views[1]!, 'comment', '3', 'In')).toBe(true);
  expect(covers(views[1]!, 'comment', '3', 'After')).toBe(false);
  expect(covers(views[2]!, 'comment', '3', 'Gone')).toBe(true);
});

test('a comment that ends in a removed table inside a text box stays anchored', () => {
  const box = (inner: string) =>
    `<w:p><w:r><w:t>Box</w:t></w:r><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" style="width:100pt;height:50pt">` +
    `<v:textbox><w:txbxContent>${inner}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`;
  const views = decidedViews(
    {
      body: `${p('Pre')}${box(para('In', commentStart(3)) + rows(rowEndingComment('Gone', 3)))}${p('After')}`,
      comments: [remark(3)],
    },
    { body: `${p('Pre')}${box(p('In'))}${p('After')}` }
  );
  expectAnchored(views, '3');
  expect(covers(views[1]!, 'comment', '3', 'In')).toBe(true);
  expect(covers(views[2]!, 'comment', '3', 'Gone')).toBe(true);
});

test('a header that ends in a removed table holding a comment reference is refused', () => {
  // A header (`CT_HdrFtr`, 17.10.4) can end in a table. A paragraph added after it for the
  // reference would stay in both documents, so the compare refuses with that reason.
  const result = compareDocuments(
    buildDocx({
      body: p('Body'),
      headers: {
        default: para('H', commentStart(3)) + rows(rowEndingComment('B', 3)),
        first: undefined,
        even: undefined,
      },
      comments: [remark(3)],
    }),
    buildDocx({
      body: p('Body'),
      headers: { default: p('H'), first: undefined, even: undefined },
    }),
    { authorName: 'Test', date: DATE }
  );
  if (result.ok) throw new Error('The compare must refuse.');
  expect(result).toMatchObject({ code: 'unsupportedContent', reason: 'untrackedContent' });
  expect(result.message).toContain('comment reference');
});

test('a header that ends in a table whose removed last row holds a reference is refused', () => {
  // The kept row before the removed row comes before the range end, so it cannot take it.
  const header = (body: string) => ({ default: body, first: undefined, even: undefined });
  const result = compareDocuments(
    buildDocx({
      body: p('Body'),
      headers: header(para('H', commentStart(3)) + rows(tableRow('A'), rowEndingComment('B', 3))),
      comments: [remark(3)],
    }),
    buildDocx({ body: p('Body'), headers: header(p('H') + rows(tableRow('A'))) }),
    { authorName: 'Test', date: DATE }
  );
  if (result.ok) throw new Error('The compare must refuse.');
  expect(result).toMatchObject({ code: 'unsupportedContent', reason: 'untrackedContent' });
  expect(result.message).toContain('comment reference');
});
