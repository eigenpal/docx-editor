/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// How a compare groups its changes: a rewritten passage reads as its new paragraphs, then its
// old ones, and lightly edited paragraphs keep the words they share. Each compare also passes
// its own accept and reject check.
import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { applyTreeOp, readOoxmlPackage, serializeOoxmlPart } from '@docx-editor.dev/core/store';
import { compareDocuments } from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOC = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const p = (text: string) =>
  text === '' ? '<w:p/>' : `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const table = (text: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${p(text)}</w:tc></w:tr></w:tbl>`;

function docx(body: string): Uint8Array {
  return zipSync(
    {
      '[Content_Types].xml': strToU8(
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
          '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
          '<Default Extension="xml" ContentType="application/xml"/>' +
          `<Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/></Types>`
      ),
      '_rels/.rels': strToU8(
        `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${OFFICE_DOC}/officeDocument" Target="word/document.xml"/></Relationships>`
      ),
      'word/document.xml': strToU8(
        `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`
      ),
    },
    { mtime: new Date(2026, 0, 1) }
  );
}

/**
 * The main story as words and paragraph marks, each tagged `+` (inserted), `-` (deleted), or
 * `=` (unchanged), in document order. A mark is written `¶`.
 */
function redline(base: string, revised: string): string[] {
  const result = compareDocuments(docx(base), docx(revised), {
    authorName: 'Test',
    date: new Date('2026-01-10T12:00:00Z'),
  });
  if (!result.ok) throw new Error(result.message);
  const xml = strFromU8(unzipSync(result.bytes)['word/document.xml']!);
  const out: string[] = [];
  for (const paragraph of xml.match(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g) ?? []) {
    const properties = /<w:pPr>[\s\S]*?<\/w:pPr>/.exec(paragraph)?.[0] ?? '';
    const content = paragraph.replace(properties, '');
    let state = '=';
    for (const [tag] of content.matchAll(
      /<\/?w:(?:ins|del)\b[^>]*>|<w:(?:t|delText)\b[^>]*>[^<]*/g
    )) {
      if (tag.startsWith('<w:ins')) state = '+';
      else if (tag.startsWith('<w:del') && !tag.startsWith('<w:delText')) state = '-';
      else if (tag.startsWith('</w:')) state = '=';
      else
        for (const word of tag.replace(/^<[^>]*>/, '').match(/\S+/g) ?? []) out.push(state + word);
    }
    const mark = /<w:rPr>[\s\S]*?<w:(ins|del)\b/.exec(properties)?.[1];
    out.push((mark === 'ins' ? '+' : mark === 'del' ? '-' : '=') + '¶');
  }
  return out;
}

/** The tags of a redline with runs of the same tag collapsed: `+-=` for a clean replacement. */
const shape = (items: readonly string[]) =>
  items
    .map((item) => item[0])
    .join('')
    .replace(/(.)\1+/g, '$1');

test('a rewritten passage between empty paragraphs reads as its new paragraphs, then its old ones', () => {
  const base = [
    p('Kept opening line'),
    p('Alpha harbour lantern'),
    p(''),
    p('Bravo meadow cobble'),
    p(''),
    p('Charlie orchard ribbon'),
    p('Kept closing line'),
  ].join('');
  const revised = [
    p('Kept opening line'),
    p('Delta quarry violin'),
    p(''),
    p('Echo glacier pepper'),
    p(''),
    p('Foxtrot saddle marble'),
    p('Kept closing line'),
  ].join('');
  const result = redline(base, revised);
  // One insertion of the new passage and one deletion of the old: no old paragraph sits
  // between two new ones.
  expect(shape(result)).toBe('=+-=');
  expect(result.filter((item) => item.startsWith('+')).join(' ')).toBe(
    '+Delta +quarry +violin +¶ +¶ +Echo +glacier +pepper +¶ +¶ +Foxtrot +saddle +marble +¶'
  );
});

test('new paragraphs go before a deleted table and the deleted text after it', () => {
  const base = [
    p('Kept opening line'),
    table('Old cell words'),
    p('Old trailing remnant'),
    p('End'),
  ].join('');
  const revised = [p('Kept opening line'), p('Fresh replacement phrase'), p('End')].join('');
  const result = redline(base, revised);
  const firstInserted = result.findIndex((item) => item.startsWith('+'));
  const firstDeleted = result.findIndex((item) => item.startsWith('-'));
  expect(result[firstInserted]).toBe('+Fresh');
  expect(firstInserted).toBeLessThan(firstDeleted);
  expect(result.indexOf('-Old')).toBeGreaterThan(result.indexOf('+¶'));
});

test('paragraphs that share a few words keep them unchanged', () => {
  // Each paragraph keeps two of its ten words: related text, edited word by word.
  const base = [
    p('Kept opening line'),
    p('Report alpha bravo charlie delta echo foxtrot golf hotel summary'),
    p('Notice india juliet kilo lima mike november oscar papa deadline'),
    p('Kept closing line'),
  ].join('');
  const revised = [
    p('Kept opening line'),
    p('Report quebec romeo sierra tango uniform victor whiskey xray summary'),
    p('Notice yankee zulu amber bronze copper dune ember frost deadline'),
    p('Kept closing line'),
  ].join('');
  const result = redline(base, revised);
  for (const word of ['Report', 'summary', 'Notice', 'deadline'])
    expect(result).toContain(`=${word}`);
});

/** The output main document part. */
function compared(base: string, revised: string): string {
  const result = compareDocuments(docx(base), docx(revised), {
    authorName: 'Test',
    date: new Date('2026-01-10T12:00:00Z'),
  });
  if (!result.ok) throw new Error(result.message);
  return strFromU8(unzipSync(result.bytes)['word/document.xml']!);
}

/** The output paragraphs that contain `needle`, each with its mark state: `+`, `-`, or `=`. */
function paragraphsWith(xml: string, needle: string): string[] {
  return (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? [])
    .filter((paragraph) => paragraph.includes(needle))
    .map((paragraph) => {
      const properties = /<w:pPr>[\s\S]*?<\/w:pPr>/.exec(paragraph)?.[0] ?? '';
      const mark = /<w:rPr>[\s\S]*?<w:(ins|del)\b/.exec(properties)?.[1];
      return mark === 'ins' ? '+' : mark === 'del' ? '-' : '=';
    });
}

test('unrelated paragraphs that share only common short words are replaced as a whole', () => {
  const base = [
    p('Kept opening line'),
    p('Contract terms of the supplier are final and binding upon the parties'),
    p('Payment is due within thirty days of the invoice date'),
    p('Kept closing line'),
  ].join('');
  const revised = [
    p('Kept opening line'),
    p('Our team will visit the site on Monday and review the plans'),
    p('Bring a copy of the drawings to the meeting'),
    p('Kept closing line'),
  ].join('');
  const result = redline(base, revised);
  expect(shape(result)).toBe('=+-=');
});

test('unrelated paragraphs that share one common two-word phrase are replaced as a whole', () => {
  const pairs: [string[], string[]][] = [
    [
      [
        'Sales in the third quarter rose by twelve percent compared to the prior year.',
        'The board approved the budget for the next fiscal year.',
      ],
      [
        'Our new office in the city centre opens to the public in March.',
        'Staff should submit expense reports by the end of the month.',
      ],
    ],
    [
      [
        'The Employee shall devote full working time to the business of the Company.',
        'Holidays are taken at times agreed with the manager.',
      ],
      [
        'This policy applies to all visitors to the site.',
        'Visitors must sign in at reception and wear a badge.',
      ],
    ],
    [
      [
        'Interest accrues at the rate of four percent per annum.',
        'Late payments incur a fee of fifty pounds.',
      ],
      [
        'The warehouse is located at the end of the industrial estate.',
        'Parking is available for staff and visitors.',
      ],
    ],
  ];
  for (const [old, fresh] of pairs) {
    const wrap = (texts: string[]) =>
      [p('Kept opening line'), ...texts.map(p), p('Kept closing line')].join('');
    expect(shape(redline(wrap(old), wrap(fresh)))).toBe('=+-=');
  }
});

test('short paragraphs that keep their middle words keep them unchanged', () => {
  const wrap = (texts: string[]) =>
    [p('Kept opening line'), ...texts.map(p), p('Kept closing line')].join('');
  const result = redline(
    wrap(['Alice met Bob today.', 'Carol paid Dan twice.', 'Eve called Fred back.']),
    wrap(['Zoe met Bob yesterday.', 'Yuri paid Dan once.', 'Xena called Fred later.'])
  );
  for (const word of ['met', 'Bob', 'paid', 'Dan', 'called', 'Fred'])
    expect(result).toContain(`=${word}`);
  expect(result).toContain('-Alice');
  expect(result).toContain('+Zoe');
});

test('a short heading that keeps a common phrase does not keep scattered words in the text after it', () => {
  const heading = (text: string) =>
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const result = redline(
    [
      heading('Scope of the work'),
      p('The supplier shall deliver the goods within ten days of the order date.'),
      p('Kept closing line'),
    ].join(''),
    [
      heading('Terms of the deal'),
      p('Our team will visit the site on Monday and then write a short report.'),
      p('Kept closing line'),
    ].join('')
  );
  // The headings share half of their words, so they keep "of the". The body paragraphs share
  // only scattered words, so the new one is inserted whole and the old one deleted whole.
  expect(result.filter((item) => item.startsWith('='))).toEqual([
    ...['=of', '=the'],
    ...['=Kept', '=closing', '=line', '=¶'],
  ]);
  const body = (item: string) => /supplier|goods|Monday|report/.test(item);
  expect(shape(result.filter((item) => body(item) || item.startsWith('=')))).toBe('=+-=');
});

test('a short sentence that keeps a common phrase does not keep scattered words in the next one', () => {
  const wrap = (texts: string[]) =>
    [p('Kept opening line'), ...texts.map(p), p('Kept closing line')].join('');
  const result = redline(
    wrap([
      'Meet in the lobby.',
      'Staff should submit expense reports by the end of the month and keep receipts.',
    ]),
    wrap([
      'Wait in the car.',
      'Interest accrues at the rate of four percent per annum on all late sums.',
    ])
  );
  // The short sentences keep "in the". The long ones keep no scattered word: the new one is
  // inserted whole and the old one deleted whole.
  expect(result.filter((item) => item.startsWith('='))).toEqual([
    ...['=Kept', '=opening', '=line', '=¶', '=in', '=the'],
    ...['=Kept', '=closing', '=line', '=¶'],
  ]);
  const longer = (item: string) => /Interest|accrues|annum|Staff|expense|receipts/.test(item);
  expect(shape(result.filter((item) => longer(item) || item.startsWith('=')))).toBe('=+-=');
});

const blankWith = (inner: string) => `<w:p>${inner}</w:p>`;

test('a bookmark on an unchanged blank line stays on that line', () => {
  const bookmark = '<w:bookmarkStart w:id="7" w:name="bm"/><w:bookmarkEnd w:id="7"/>';
  const xml = compared(
    [p('Alpha one'), blankWith(bookmark), p('Bravo two')].join(''),
    [p('Charlie three'), blankWith(bookmark), p('Delta four')].join('')
  );
  expect(paragraphsWith(xml, 'w:name="bm"')).toEqual(['=']);
});

test('a deletion around a bookmarked blank line leaves the bookmark on that line', () => {
  const bookmark = '<w:bookmarkStart w:id="7" w:name="bm"/><w:bookmarkEnd w:id="7"/>';
  const xml = compared(
    [
      p('Kept line'),
      p('Old words here'),
      blankWith(bookmark),
      p('More old words'),
      p('End line'),
    ].join(''),
    [p('Kept line'), blankWith(bookmark), p('End line')].join('')
  );
  // The blank line keeps its mark, so the bookmark does not join the next paragraph on accept.
  expect(paragraphsWith(xml, 'w:name="bm"')).toEqual(['=']);
  const line = (xml.match(/<w:p[ >][\s\S]*?<\/w:p>/g) ?? []).find((x) => x.includes('w:name="bm"'));
  expect(line).not.toContain('<w:t');
  expect(line).not.toContain('<w:delText');
});

/** The bookmark on a blank line: `w:bookmarkStart` and `w:bookmarkEnd` with one id. */
const bookmarked = (id: number, name: string) =>
  blankWith(`<w:bookmarkStart w:id="${id}" w:name="${name}"/><w:bookmarkEnd w:id="${id}"/>`);

/**
 * The main story after all changes are accepted or rejected, one entry per paragraph: the
 * names of its bookmarks in brackets, the ids of its comment ranges in braces, then its text.
 */
function decided(base: string, revised: string, op: 'acceptAllRevisions' | 'rejectAllRevisions') {
  const result = compareDocuments(docx(base), docx(revised), {
    authorName: 'Test',
    date: new Date('2026-01-10T12:00:00Z'),
  });
  if (!result.ok) throw new Error(result.message);
  const read = readOoxmlPackage(result.bytes);
  if (!read.ok) throw new Error(read.reason);
  const applied = applyTreeOp(read.package.parts.get(read.package.mainDocumentPart)!, { op });
  if (!applied.ok) throw new Error(applied.reason);
  const xml = serializeOoxmlPart(applied.part);
  return (xml.match(/<w:p[ >][\s\S]*?<\/w:p>|<w:p\/>/g) ?? []).map((paragraph) => {
    const names = [...paragraph.matchAll(/<w:bookmarkStart\b[^>]*w:name="([^"]*)"/g)];
    const ranges = [...paragraph.matchAll(/<w:commentRangeStart\b[^>]*w:id="([^"]*)"/g)];
    const text = [...paragraph.matchAll(/<w:t\b[^>]*>([^<]*)/g)].map((m) => m[1]).join('');
    return names.map((m) => `[${m[1]}]`).join('') + ranges.map((m) => `{${m[1]}}`).join('') + text;
  });
}

test('an inserted paragraph after a bookmarked blank line leaves the bookmark on that line', () => {
  const base = [
    p('Kept line'),
    p('Old words here'),
    bookmarked(7, 'bm'),
    p('More old words'),
    p('End line'),
  ].join('');
  const revised = [p('Kept line'), bookmarked(7, 'bm'), p('Fresh new text'), p('End line')].join(
    ''
  );
  expect(decided(base, revised, 'acceptAllRevisions')).toEqual([
    'Kept line',
    '[bm]',
    'Fresh new text',
    'End line',
  ]);
  expect(decided(base, revised, 'rejectAllRevisions')).toEqual([
    'Kept line',
    'Old words here',
    '[bm]',
    'More old words',
    'End line',
  ]);
});

test('an inserted paragraph after a blank line with a comment range leaves the range on that line', () => {
  const range = blankWith('<w:commentRangeStart w:id="5"/><w:commentRangeEnd w:id="5"/>');
  const base = [p('Kept line'), p('Old words here'), range, p('More old words'), p('End line')];
  const revised = [p('Kept line'), range, p('Fresh new text'), p('End line')];
  expect(decided(base.join(''), revised.join(''), 'acceptAllRevisions')).toEqual([
    'Kept line',
    '{5}',
    'Fresh new text',
    'End line',
  ]);
  expect(decided(base.join(''), revised.join(''), 'rejectAllRevisions')).toEqual([
    'Kept line',
    'Old words here',
    '{5}',
    'More old words',
    'End line',
  ]);
});

test('bookmarked blank lines in a row each keep their bookmark between deletions', () => {
  const lines = [bookmarked(1, 'b1'), bookmarked(2, 'b2'), bookmarked(3, 'b3')];
  const base = [
    p('Kept line'),
    p('Old words here'),
    ...lines,
    p('More old words'),
    p('End line'),
  ].join('');
  const revised = [p('Kept line'), ...lines, p('End line')].join('');
  expect(decided(base, revised, 'acceptAllRevisions')).toEqual([
    'Kept line',
    '[b1]',
    '[b2]',
    '[b3]',
    'End line',
  ]);
  expect(decided(base, revised, 'rejectAllRevisions')).toEqual([
    'Kept line',
    'Old words here',
    '[b1]',
    '[b2]',
    '[b3]',
    'More old words',
    'End line',
  ]);
});

test('a comment range on an unchanged blank line stays on that line', () => {
  const range = '<w:commentRangeStart w:id="3"/><w:commentRangeEnd w:id="3"/>';
  const xml = compared(
    [p('Alpha one'), blankWith(range), p('Bravo two')].join(''),
    [p('Charlie three'), blankWith(range), p('Delta four')].join('')
  );
  expect(paragraphsWith(xml, '<w:commentRangeStart')).toEqual(['=']);
});

test('an unchanged section break between rewritten paragraphs stays unchanged', () => {
  const sectionBreak = '<w:p><w:pPr><w:sectPr/></w:pPr></w:p>';
  const xml = compared(
    [p('Alpha one'), sectionBreak, p('Bravo two')].join(''),
    [p('Charlie three'), sectionBreak, p('Delta four')].join('')
  );
  expect(paragraphsWith(xml, '<w:sectPr')).toEqual(['=']);
});

test('a deletion and an insertion on either side of a kept blank line stay apart', () => {
  const heading = (text: string) =>
    `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const base = [p('Kept opening line'), heading('Old gone words'), p(''), p('Kept closing line')];
  const revised = [
    p('Kept opening line'),
    p(''),
    heading('New fresh words'),
    p('Kept closing line'),
  ];
  const result = redline(base.join(''), revised.join(''));
  expect(result).toEqual([
    '=Kept',
    '=opening',
    '=line',
    '=¶',
    '-Old',
    '-gone',
    '-words',
    '-¶',
    '=¶',
    '+New',
    '+fresh',
    '+words',
    '+¶',
    '=Kept',
    '=closing',
    '=line',
    '=¶',
  ]);
  expect(compared(base.join(''), revised.join(''))).not.toContain('<w:pPrChange');
});

test('open inserted text waits until after a deleted table', () => {
  const base = [p('Kept opening line'), table('Old cell words'), p('Tail words here')].join('');
  const revised = [p('Kept opening line'), p('Whole new para'), p('Partial Tail words here')].join(
    ''
  );
  const result = redline(base, revised);
  // The whole new paragraph goes first, the table follows, and the open insertion joins the
  // kept tail after the table.
  expect(result.indexOf('+Whole')).toBeLessThan(result.indexOf('-Old'));
  expect(result.indexOf('-Old')).toBeLessThan(result.indexOf('+Partial'));
  expect(result.slice(result.indexOf('+Partial'))).toEqual([
    '+Partial',
    '=Tail',
    '=words',
    '=here',
    '=¶',
  ]);
});

test('a deleted table at the end of a table cell and of the document', () => {
  const cell = (inner: string) =>
    `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${inner}</w:tc></w:tr></w:tbl>`;
  const nested = cell(`${p('Kept cell line')}${table('Inner old words')}${p('')}`);
  const base = [p('Kept opening line'), nested, p('Old closing words'), table('Last old words')];
  const revised = [
    p('Kept opening line'),
    cell(`${p('Kept cell line')}${p('Inner new words')}`),
    p('New closing words'),
  ];
  const result = redline(base.join(''), revised.join('') + p(''));
  expect(result).toContain('-Inner');
  expect(result).toContain('+Inner');
  expect(result).toContain('-Last');
  expect(result.indexOf('+New')).toBeLessThan(result.indexOf('-Last'));
});
