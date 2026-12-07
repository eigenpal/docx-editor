/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Document structure that the synthetic corpus does not build: a main story without the
// relationships namespace, sections with their own headers, block content controls that go,
// and notes that nothing references. Each compare must succeed and pass its own check.
import { expect, test } from 'bun:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { solidPng } from '../../../../../scripts/compare-corpus/docx-builder.ts';
import { inlineImage } from '../../../../../scripts/compare-corpus/xml.ts';
import { compareDocuments } from '../index.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const WPS = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const DATE = new Date('2026-01-10T12:00:00Z');

interface Part {
  readonly name: string;
  readonly type: string;
  readonly rel: string;
  readonly xml: string;
}

const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const header = (name: string, text: string): Part => ({
  name,
  type: `${CT}.header+xml`,
  rel: 'header',
  xml: `<w:hdr xmlns:w="${W}">${p(text)}</w:hdr>`,
});

function docx(
  body: string,
  parts: readonly Part[] = [],
  declareR = true,
  extra: Record<string, Uint8Array> = {}
): Uint8Array {
  const overrides = parts
    .map((part) => `<Override PartName="/word/${part.name}" ContentType="${part.type}"/>`)
    .join('');
  const rels = parts
    .map(
      (part, i) => `<Relationship Id="rId${i + 1}" Type="${R}/${part.rel}" Target="${part.name}"/>`
    )
    .join('');
  const files: Record<string, Uint8Array> = {
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Default Extension="png" ContentType="image/png"/>' +
        `<Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/>` +
        `${overrides}</Types>`
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${PKG}"><Relationship Id="rId1" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}" xmlns:mc="${MC}" xmlns:wps="${WPS}"${declareR ? ` xmlns:r="${R}"` : ''}><w:body>${body}</w:body></w:document>`
    ),
  };
  if (parts.length > 0) {
    files['word/_rels/document.xml.rels'] = strToU8(
      `<Relationships xmlns="${PKG}">${rels}</Relationships>`
    );
  }
  for (const part of parts) files[`word/${part.name}`] = strToU8(part.xml);
  Object.assign(files, extra);
  return zipSync(files, { mtime: new Date(2026, 0, 1) });
}

function compare(base: Uint8Array, revised: Uint8Array) {
  const result = compareDocuments(base, revised, { authorName: 'Test', date: DATE });
  if (!result.ok) throw new Error(result.message);
  return { files: unzipSync(result.bytes), revisionCount: result.revisionCount };
}

test('a header added to an original that declares no relationships namespace', () => {
  const base = docx(`${p('Body text')}<w:sectPr/>`, [], false);
  const revised = docx(
    `${p('Body text')}<w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr>`,
    [header('header1.xml', 'New header')]
  );
  const { files } = compare(base, revised);
  const document = strFromU8(files['word/document.xml']!);
  expect(document).toMatch(/<w:headerReference\b[^>]*\br:id="rId\w+"/);
  const added = Object.keys(files).find((name) => /^word\/compare-header/.test(name));
  expect(strFromU8(files[added!]!)).toContain('New header');
});

const twoSections = (first: string, last: string, text = 'Section two') =>
  docx(
    `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr></w:pPr><w:r><w:t>Section one</w:t></w:r></w:p>${p(text)}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/></w:sectPr>`,
    [header('header1.xml', first), header('header2.xml', last)]
  );

test('the final section header compares when earlier headers are the same', () => {
  const base = twoSections('First header', 'Last original');
  const revised = twoSections('First header', 'Last revised', 'Section two changed');
  const { files } = compare(base, revised);
  expect(strFromU8(files['word/header1.xml']!)).not.toContain('<w:ins');
  const last = strFromU8(files['word/header2.xml']!);
  expect(last).toContain('<w:ins');
  expect(last).toContain('<w:del');
});

test('a changed header that only an earlier section shows is compared', () => {
  const { files } = compare(
    twoSections('First original', 'Last header'),
    twoSections('First revised', 'Last header')
  );
  const first = strFromU8(files['word/header1.xml']!);
  expect(first).toContain('<w:ins');
  expect(first).toContain('<w:del');
  expect(strFromU8(files['word/header2.xml']!)).not.toContain('<w:ins');
});

test('a header that only the revised earlier section shows is inserted in a new part', () => {
  const noHeaders = docx(
    `<w:p><w:pPr><w:sectPr/></w:pPr><w:r><w:t>Section one</w:t></w:r></w:p>${p('Section two')}<w:sectPr/>`
  );
  const { files } = compare(noHeaders, twoSections('First header', 'Last header'));
  const document = strFromU8(files['word/document.xml']!);
  // The first section break now references a header part that holds the inserted text.
  const firstBreak = /<w:pPr><w:sectPr>(.*?)<\/w:sectPr>/.exec(document)?.[1] ?? '';
  const id = /<w:headerReference\b[^>]*\br:id="([^"]+)"/.exec(firstBreak)?.[1];
  expect(id).toBeDefined();
  const rels = strFromU8(files['word/_rels/document.xml.rels']!);
  const target = new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`).exec(rels)?.[1];
  const part = strFromU8(files[`word/${target}`]!);
  expect(part).toContain('First header');
  expect(part).toContain('<w:ins');
  expect(part).not.toContain('Last header');
});

test('a header the revised earlier section adds over an inherited one is refused', () => {
  // The original's second section inherits the first one's header. A reference there would
  // show an empty header after reject instead, so the compare has no faithful record.
  const threeSections = (middle: boolean) =>
    docx(
      `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr></w:pPr><w:r><w:t>One</w:t></w:r></w:p>` +
        `<w:p><w:pPr><w:sectPr>${middle ? '<w:headerReference w:type="default" r:id="rId3"/>' : ''}</w:sectPr></w:pPr><w:r><w:t>Two</w:t></w:r></w:p>` +
        `${p('Three')}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/></w:sectPr>`,
      [
        header('header1.xml', 'Inherited header'),
        header('header2.xml', 'Last header'),
        header('header3.xml', 'Middle header'),
      ]
    );
  const result = compareDocuments(threeSections(false), threeSections(true), {
    authorName: 'Test',
    date: DATE,
  });
  expect(result.ok).toBe(false);
  if (!result.ok)
    expect(result).toMatchObject({ code: 'unsupportedContent', reason: 'headerFooter' });
});

test('a removed section break keeps its own header, and an added one shows the revised header', () => {
  // The documents have other numbers of sections, so no section pairs by position. A break
  // only one document has carries its own headers: the compare deletes or inserts the break
  // with them, and the self-check verifies what every section shows after accept and reject.
  const twoSections = (first: string, last: string) =>
    docx(
      `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr></w:pPr><w:r><w:t>One</w:t></w:r></w:p>` +
        `${p('Two')}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/></w:sectPr>`,
      [header('header1.xml', first), header('header2.xml', last)]
    );
  const oneSection = docx(
    `${p('One')}${p('Two')}<w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr>`,
    [header('header1.xml', 'Last header')]
  );
  const removed = compareDocuments(twoSections('Old first header', 'Last header'), oneSection, {
    authorName: 'Test',
    date: DATE,
  });
  if (!removed.ok) throw new Error(removed.message);
  const added = compareDocuments(oneSection, twoSections('New first header', 'Last header'), {
    authorName: 'Test',
    date: DATE,
  });
  if (!added.ok) throw new Error(added.message);
  const files = unzipSync(added.bytes);
  const document = strFromU8(files['word/document.xml']!);
  const firstBreak = /<w:pPr>.*?<w:sectPr>(.*?)<\/w:sectPr>/.exec(document)?.[1] ?? '';
  // The relationships prefix is whatever the writer declares.
  const id = /<w:headerReference\b[^>]*\b\w+:id="([^"]+)"/.exec(firstBreak)?.[1];
  const rels = strFromU8(files['word/_rels/document.xml.rels']!);
  const target = new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`).exec(rels)?.[1];
  // The added break shows a new part whose content is all inserted.
  const part = strFromU8(files[`word/${target}`]!);
  expect(part).toContain('New first header');
  expect(part).toContain('<w:ins');
});

// The original has two sections and the revised document three, so no section pairs by
// position. The first section break stays in both, with the original's header part.
const firstBreak = `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr></w:pPr><w:r><w:t>One</w:t></w:r></w:p>`;
const middleBreak = `<w:p><w:pPr><w:sectPr><w:headerReference w:type="default" r:id="rId2"/></w:sectPr></w:pPr><w:r><w:t>Mid</w:t></w:r></w:p>`;
const headerXml = (content: string): Part => ({
  ...header('header1.xml', ''),
  xml: `<w:hdr xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">${content}</w:hdr>`,
});
function unpairedSections(first: Part, extra: Record<string, Uint8Array> = {}) {
  const base = docx(
    `${firstBreak}${p('Two')}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/></w:sectPr>`,
    [first, header('header2.xml', 'Last')],
    true,
    extra
  );
  return base;
}
function threeSections(first: Part, extra: Record<string, Uint8Array> = {}) {
  return docx(
    `${firstBreak}${middleBreak}${p('Two')}<w:sectPr><w:headerReference w:type="default" r:id="rId3"/></w:sectPr>`,
    [first, header('header2.xml', 'Middle'), header('header3.xml', 'Last')],
    true,
    extra
  );
}

test('an unpaired earlier section whose header changes only in formatting is refused', () => {
  const result = compareDocuments(
    unpairedSections(headerXml(p('Title'))),
    threeSections(headerXml('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Title</w:t></w:r></w:p>')),
    { authorName: 'Test', date: DATE }
  );
  if (result.ok) throw new Error('The compare must refuse.');
  expect(result).toMatchObject({ code: 'unsupportedContent', reason: 'headerFooter' });
});

test('an unpaired earlier section whose header changes only its image is refused', () => {
  const imageRels = (bytes: Uint8Array) => ({
    'word/_rels/header1.xml.rels': strToU8(
      `<Relationships xmlns="${PKG}"><Relationship Id="rIdImg" Type="${R}/image" Target="media/image1.png"/></Relationships>`
    ),
    'word/media/image1.png': bytes,
  });
  const picture = headerXml(`<w:p>${inlineImage('rIdImg', 1)}</w:p>`);
  const result = compareDocuments(
    unpairedSections(picture, imageRels(solidPng(4, 4, [255, 0, 0]))),
    threeSections(picture, imageRels(solidPng(4, 4, [0, 0, 255]))),
    { authorName: 'Test', date: DATE }
  );
  if (result.ok) throw new Error('The compare must refuse.');
  expect(result).toMatchObject({ code: 'unsupportedContent', reason: 'headerFooter' });
});

test('an unpaired earlier section whose header binds a prefix to another namespace is refused', () => {
  // The same markup is other content when its prefix names another namespace.
  const bound = (uri: string): Part => ({
    ...headerXml(''),
    xml: `<w:hdr xmlns:w="${W}" xmlns:foo="${uri}"><w:p foo:x="1"><w:r><w:t>Title</w:t></w:r></w:p></w:hdr>`,
  });
  const result = compareDocuments(
    unpairedSections(bound('urn:example:a')),
    threeSections(bound('urn:example:b')),
    { authorName: 'Test', date: DATE }
  );
  if (result.ok) throw new Error('The compare must refuse.');
  expect(result).toMatchObject({ code: 'unsupportedContent', reason: 'headerFooter' });
});

// Equal headers that the two documents write differently: each pair must compare as equal.
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const sameHeader = (base: Part, revised: Part, baseExtra = {}, revisedExtra = {}) => {
  const result = compareDocuments(
    unpairedSections(base, baseExtra),
    threeSections(revised, revisedExtra),
    { authorName: 'Test', date: DATE }
  );
  if (!result.ok) throw new Error(result.message);
};

test('an unpaired earlier section accepts a header that only declares more namespaces', () => {
  sameHeader(headerXml(p('Title')), {
    ...headerXml(p('Title')),
    xml: `<w:hdr xmlns:w="${W}" xmlns:w14="${W14}" xmlns:mc="${MC}" mc:Ignorable="w14">${p('Title')}</w:hdr>`,
  });
});

test('an unpaired earlier section accepts a header with other paragraph identities', () => {
  const identified = (paraId: string, textId: string): Part => ({
    ...headerXml(''),
    xml: `<w:hdr xmlns:w="${W}" xmlns:w14="${W14}"><w:p w14:paraId="${paraId}" w14:textId="${textId}"><w:r><w:t>Title</w:t></w:r></w:p></w:hdr>`,
  });
  sameHeader(identified('11111111', '22222222'), identified('33333333', '44444444'));
});

test('an unpaired earlier section accepts a header whose hyperlink has another id', () => {
  const linked = (id: string) => ({
    part: headerXml(
      `<w:p><w:hyperlink r:id="${id}"><w:r><w:t>Site</w:t></w:r></w:hyperlink></w:p>`
    ),
    rels: {
      'word/_rels/header1.xml.rels': strToU8(
        `<Relationships xmlns="${PKG}"><Relationship Id="${id}" Type="${R}/hyperlink" Target="https://example.com/" TargetMode="External"/></Relationships>`
      ),
    },
  });
  const base = linked('rId1');
  const revised = linked('rId9');
  sameHeader(base.part, revised.part, base.rels, revised.rels);
});

test('an unpaired earlier section accepts a header whose equal image has another id', () => {
  const pictured = (id: string) => ({
    part: headerXml(`<w:p>${inlineImage(id, 1)}</w:p>`),
    rels: {
      'word/_rels/header1.xml.rels': strToU8(
        `<Relationships xmlns="${PKG}"><Relationship Id="${id}" Type="${R}/image" Target="media/image1.png"/></Relationships>`
      ),
      'word/media/image1.png': solidPng(4, 4, [255, 0, 0]),
    },
  });
  const base = pictured('rIdImg');
  const revised = pictured('rId7');
  sameHeader(base.part, revised.part, base.rels, revised.rels);
});

test('an unpaired earlier section with the same header adds no unused header part', () => {
  const { files, revisionCount } = compare(
    unpairedSections(headerXml(p('Title'))),
    threeSections(headerXml(p('Title')))
  );
  const rels = strFromU8(files['word/_rels/document.xml.rels']!);
  const document = strFromU8(files['word/document.xml']!);
  // Every header relationship is one that a section break names.
  for (const [, id] of rels.matchAll(/Id="([^"]+)"[^>]*\/header"/g))
    expect(document).toContain(`:id="${id}"`);
  const headers = Object.keys(files).filter((name) => /^word\/.*header.*\.xml$/.test(name));
  expect(headers.sort()).toEqual([
    'word/compare-header-default-s2.xml',
    'word/header1.xml',
    'word/header2.xml',
  ]);
  // The inserted break with its paragraph, and the inserted middle header.
  expect(revisionCount).toBe(2);
});

test('block content controls that go are compared: their content is deleted, their shells stay', () => {
  const control = (text: string) =>
    `<w:sdt><w:sdtPr><w:alias w:val="${text}"/></w:sdtPr><w:sdtContent>${p(text)}</w:sdtContent></w:sdt>`;
  const base = docx(
    `${p('Kept')}${control('First control')}${control('Second control')}<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>${p('End')}<w:sectPr/>`
  );
  const revised = docx(
    `${p('Kept')}<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>${p('End')}<w:sectPr/>`
  );
  const result = compareDocuments(base, revised, { authorName: 'Test', date: DATE });
  if (!result.ok) throw new Error(result.message);
  const xml = strFromU8(unzipSync(result.bytes)['word/document.xml']!);
  // The controls stay, with their text recorded as deleted.
  expect(xml.match(/<w:sdt>/g)).toHaveLength(2);
  expect(xml).toMatch(/<w:delText[^>]*>First control<\/w:delText>/);
  expect(xml).toMatch(/<w:delText[^>]*>Second control<\/w:delText>/);
});

test('notes that nothing references do not take part', () => {
  const notes = (text: string): Part => ({
    name: 'endnotes.xml',
    type: `${CT}.endnotes+xml`,
    rel: 'endnotes',
    xml:
      `<w:endnotes xmlns:w="${W}">` +
      `<w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>` +
      `<w:endnote w:id="1">${p(text)}</w:endnote></w:endnotes>`,
  });
  const base = docx(`${p('Body text')}<w:sectPr/>`);
  const revised = docx(`${p('Body text changed')}<w:sectPr/>`, [notes('Orphan note')]);
  const { files } = compare(base, revised);
  expect(strFromU8(files['word/document.xml']!)).toContain('<w:ins');
  const back = compare(revised, base);
  expect(strFromU8(back.files['word/document.xml']!)).toContain('<w:del');
});

test('a change inside a content-locked control is refused with its reason', () => {
  const control = (text: string) =>
    `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${p(text)}</w:sdtContent></w:sdt>`;
  const base = docx(`${control('Locked words here')}${p('End')}<w:sectPr/>`);
  const revised = docx(`${control('Locked text here')}${p('End')}<w:sectPr/>`);
  const result = compareDocuments(base, revised, { authorName: 'Test', date: DATE });
  expect(result.ok).toBe(false);
  if (!result.ok) {
    expect(result.code).toBe('unsupportedContent');
    expect(result.message).toContain('locked or bound to data');
  }
  // Text outside the control still compares.
  const outside = docx(`${control('Locked words here')}${p('End changed')}<w:sectPr/>`);
  expect(compareDocuments(base, outside, { authorName: 'Test', date: DATE }).ok).toBe(true);
});

test('an input whose tracked changes cannot be accepted is refused', () => {
  const table = `<w:tbl><w:tblPr><w:ins w:id="20" w:author="A"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${p('Cell')}</w:tc></w:tr></w:tbl>`;
  const odd = docx(`${p('Text')}${table}${p('End')}<w:sectPr/>`);
  const plain = docx(`${p('Text')}${p('End')}<w:sectPr/>`);
  const original = compareDocuments(odd, plain, { authorName: 'Test', date: DATE });
  expect(original.ok ? '' : original.message).toContain('original document holds tracked changes');
  const revised = compareDocuments(plain, odd, { authorName: 'Test', date: DATE });
  expect(revised.ok ? '' : revised.message).toContain('revised document holds tracked changes');
});

test('a cell that starts with a nested table keeps its order', () => {
  const grid = '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>';
  const table = (cell: string) => `<w:tbl>${grid}<w:tr><w:tc>${cell}</w:tc></w:tr></w:tbl>`;
  const nested = table(p('Inner cell'));
  const base = docx(`${p('Before')}${table(`${nested}${p('Outer pad')}`)}${p('After')}<w:sectPr/>`);
  const revised = docx(`${p('Before')}${table(p('Replaced cell'))}${p('After')}<w:sectPr/>`);
  const { files } = compare(base, revised);
  const document = strFromU8(files['word/document.xml']!);
  expect(document.indexOf('Inner cell')).toBeLessThan(document.indexOf('Outer pad'));
});

test('a choice that requires a prefix the part root declares', () => {
  const choice = (text: string) =>
    `<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:t>${text}</w:t></mc:Choice>` +
    `<mc:Fallback><w:t>${text}</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
  const base = docx(`${choice('Shape')}${p('Body text')}<w:sectPr/>`);
  const revised = docx(`${choice('Shape')}${p('Body text changed')}<w:sectPr/>`);
  expect(compare(base, base).revisionCount).toBe(0);
  const { files } = compare(base, revised);
  expect(strFromU8(files['word/document.xml']!)).toMatch(/xmlns:wps=/);
});

test('a reference that leads nowhere in both documents stays as written', () => {
  const chart = `<w:p><w:r><w:t>Chart </w:t></w:r><w:r><w:drawing><c:chart xmlns:c="urn:chart" r:id="rId9"/></w:drawing></w:r></w:p>`;
  const base = docx(`${chart}${p('Body text')}<w:sectPr/>`);
  const revised = docx(`${chart}${p('Body text changed')}<w:sectPr/>`);
  expect(compare(base, base).revisionCount).toBe(0);
  const { files } = compare(base, revised);
  expect(strFromU8(files['word/document.xml']!)).toMatch(/<c:chart [\w.-]+:id="rId9"/);
});
