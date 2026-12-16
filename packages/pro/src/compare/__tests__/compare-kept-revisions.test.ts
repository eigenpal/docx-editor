/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// `keepOriginalRevisions`: the original's tracked changes stay, and the compare records the
// differences from its accepted state on top. A deletion of text the original inserts nests
// inside that insertion (`w:ins` > `w:del`), and a deletion the revised document undoes stays,
// followed by an insertion of the same text.
import { describe, expect, test } from 'bun:test';
import {
  applyTreeOp,
  readOoxmlPackage,
  readOoxmlPart,
  serializeOoxmlPart,
  withPart,
  writeOoxmlPackage,
  type OoxmlNode,
  type OoxmlPackage,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { buildDocx, type DocSpec } from '../../../../../scripts/compare-corpus/docx-builder.ts';
import { compareDocuments, type CompareDocumentsOptions } from '../index.ts';

const DATE = new Date('2026-12-12T09:00:00Z');
const THEM = 'w:author="Counterparty" w:date="2026-12-01T10:00:00Z"';
const r = (text: string, rPr = '') => `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const dr = (text: string) => `<w:r><w:delText xml:space="preserve">${text}</w:delText></w:r>`;
const ins = (id: number, content: string) => `<w:ins w:id="${id}" ${THEM}>${content}</w:ins>`;
const del = (id: number, content: string) => `<w:del w:id="${id}" ${THEM}>${content}</w:del>`;
const p = (content: string, pPr = '') => `<w:p>${pPr}${content}</w:p>`;
const markIns = (id: number) => `<w:pPr><w:rPr><w:ins w:id="${id}" ${THEM}/></w:rPr></w:pPr>`;
const markDel = (id: number) => `<w:pPr><w:rPr><w:del w:id="${id}" ${THEM}/></w:rPr></w:pPr>`;

function keep(original: DocSpec, revised: DocSpec, options: CompareDocumentsOptions = {}) {
  return compareDocuments(buildDocx(original), buildDocx(revised), {
    authorName: 'Us',
    date: DATE,
    keepOriginalRevisions: true,
    ...options,
  });
}

function packageOf(bytes: Uint8Array): OoxmlPackage {
  const read = readOoxmlPackage(bytes);
  if (!read.ok) throw new Error(read.reason);
  return read.package;
}

const mainPart = (pkg: OoxmlPackage) => pkg.parts.get(pkg.mainDocumentPart)!;

/** `bytes` with the note text `NOTE` replaced by `runs`: the builder writes note text only. */
function withNoteRuns(bytes: Uint8Array, runs: string): Uint8Array {
  const pkg = packageOf(bytes);
  const notes = [...pkg.parts.values()].find((part) => part.root.localName === 'footnotes')!;
  const xml = serializeOoxmlPart(notes).replace(
    /<w:r><w:t xml:space="preserve"> NOTE<\/w:t><\/w:r>/,
    runs
  );
  const read = readOoxmlPart(xml, { name: notes.name, contentType: notes.contentType });
  if (!read.ok) throw new Error(read.reason);
  return writeOoxmlPackage(withPart(pkg, read.part));
}

/** `bytes` with the XML of the part whose root is `root` changed by `edit`. */
function patched(bytes: Uint8Array, root: string, edit: (xml: string) => string): Uint8Array {
  const pkg = packageOf(bytes);
  const part = [...pkg.parts.values()].find((item) => item.root.localName === root)!;
  const read = readOoxmlPart(edit(serializeOoxmlPart(part)), {
    name: part.name,
    contentType: part.contentType,
  });
  if (!read.ok) throw new Error(read.reason);
  return writeOoxmlPackage(withPart(pkg, read.part));
}

/** `bytes` with the final section's header used by a first section that ends after one paragraph. */
function headerInFirstSection(bytes: Uint8Array): Uint8Array {
  return patched(bytes, 'document', (xml) => {
    const reference = /<w:headerReference\b[^>]*\/>/.exec(xml)![0];
    return xml
      .replace(reference, '')
      .replace('<w:p>', `<w:p><w:pPr><w:sectPr>${reference}</w:sectPr></w:pPr>`);
  });
}

type Element = Exclude<OoxmlNode, { kind: 'textValue' }>;
const isElement = (node: OoxmlNode): node is Element => node.kind !== 'textValue';
const kids = (node: Element): Element[] => node.children.filter(isElement) as Element[];
const attribute = (node: Element, name: string) =>
  node.attributes.find((item) => item.localName === name)?.value;

/** Node ids of every revision site by `author`. */
function sitesBy(node: OoxmlNode, author: string, out: string[] = []): string[] {
  if (!isElement(node)) return out;
  if (attribute(node, 'author') === author) out.push(node.id);
  for (const child of node.children) sitesBy(child, author, out);
  return out;
}

function decided(
  part: OoxmlPart,
  op: 'acceptAllRevisions' | 'rejectAllRevisions',
  author?: string
) {
  if (!serializeOoxmlPart(part).includes('w:author=')) return part;
  const result = applyTreeOp(
    part,
    author === undefined ? { op } : { op, siteNodeIds: sitesBy(part.root, author) }
  );
  if (!result.ok) throw new Error(`${op}: ${result.reason}`);
  return result.part;
}

/**
 * The part's paragraphs as text, each run marked with the revisions around it, outermost
 * first: `[+Counterparty -Us]sixty`. Adjacent runs with the same marks join, so run splits do
 * not count.
 */
function markup(part: OoxmlPart): string[] {
  const out: string[] = [];
  const visit = (node: Element) => {
    if (node.localName === 'p') {
      const pieces: { marks: string; text: string }[] = [];
      const inline = (child: Element, marks: string[]) => {
        if (child.localName === 'pPr') return;
        if (child.localName === 'ins' || child.localName === 'del') {
          const sign = child.localName === 'ins' ? '+' : '-';
          for (const item of kids(child))
            inline(item, [...marks, `${sign}${attribute(child, 'author')}`]);
          return;
        }
        if (child.localName === 't' || child.localName === 'delText') {
          const text = child.children.map((item) => (isElement(item) ? '' : item.value)).join('');
          const key = marks.join(' ');
          const last = pieces[pieces.length - 1];
          if (last && last.marks === key) last.text += text;
          else pieces.push({ marks: key, text });
          return;
        }
        for (const item of kids(child)) inline(item, marks);
      };
      for (const child of kids(node)) inline(child, []);
      const pPr = kids(node).find((child) => child.localName === 'pPr');
      const rPr = pPr && kids(pPr).find((child) => child.localName === 'rPr');
      const mark = (rPr ? kids(rPr) : [])
        .filter((child) => child.localName === 'ins' || child.localName === 'del')
        .map((child) => `${child.localName === 'ins' ? '+' : '-'}${attribute(child, 'author')}`)
        .join(' ');
      out.push(
        pieces
          .map((piece) => (piece.marks ? `[${piece.marks}]${piece.text}` : piece.text))
          .join('|') + (mark ? ` ¶[${mark}]` : '')
      );
      return;
    }
    for (const child of kids(node)) visit(child);
  };
  visit(part.root as Element);
  return out;
}

const plain = (part: OoxmlPart) => markup(part).filter((text) => text !== '');

/** Checks the three views of a kept compare against the original and revised documents. */
function expectViews(result: Uint8Array, original: Uint8Array, revised: Uint8Array) {
  const out = mainPart(packageOf(result));
  const before = mainPart(packageOf(original));
  const after = mainPart(packageOf(revised));
  expect(plain(decided(out, 'acceptAllRevisions'))).toEqual(
    plain(decided(after, 'acceptAllRevisions'))
  );
  expect(plain(decided(out, 'rejectAllRevisions'))).toEqual(
    plain(decided(before, 'rejectAllRevisions'))
  );
  // Rejecting only the compare's changes gives the original with its tracked changes.
  expect(markup(decided(out, 'rejectAllRevisions', 'Us'))).toEqual(markup(before));
}

/** The markup from the probe: four changes by the other side, three differences of ours. */
const markupBody = [
  p(`${r('The term is ')}${ins(1, r('twelve months and '))}${r('renews yearly.')}`),
  p(`${r('Payment is due in ')}${del(2, dr('thirty'))}${ins(3, r('sixty'))}${r(' days.')}`),
  p(ins(5, r('A new clause from the counterparty.')), markIns(4)),
  p(del(7, dr('An old clause the counterparty deletes.')), markDel(6)),
  p(r('The last clause stays unchanged.')),
].join('');

describe('keepOriginalRevisions', () => {
  test('nests our changes in theirs and keeps theirs as they were', () => {
    const original = buildDocx({ body: markupBody });
    const revised = buildDocx({
      body: [
        p(r('The term is twelve months renews yearly.')),
        p(r('Payment is due in thirty days.')),
        p(r('An old clause the counterparty deletes.')),
        p(r('The last clause stays unchanged. Added by us.')),
      ].join(''),
    });
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    expect(result.changed).toBe(true);
    expectViews(result.bytes, original, revised);
    const lines = markup(mainPart(packageOf(result.bytes)));
    // Their insertion holds our deletion of " and".
    expect(lines[0]).toContain('[+Counterparty -Us] and');
    // Their deletion of "thirty" stays; our insertion of it follows; their "sixty" holds our deletion.
    expect(lines[1]).toBe(
      'Payment is due in |[-Counterparty]thirty|[+Us]thirty|[+Counterparty -Us]sixty| days.'
    );
    // Their deleted paragraph keeps its deleted mark.
    expect(lines).toContain(
      '[-Counterparty]An old clause the counterparty deletes. ¶[-Counterparty]'
    );
    const xml = serializeOoxmlPart(mainPart(packageOf(result.bytes)));
    // Their revisions keep their ids and dates; ours take ids above theirs.
    for (const id of [1, 2, 3, 4, 5, 6, 7])
      expect(xml).toMatch(
        new RegExp(
          `w:id="${id}"[^>]*w:author="Counterparty"|w:author="Counterparty"[^>]*w:id="${id}"`
        )
      );
    const ours = [...xml.matchAll(/<w:(?:ins|del)\b[^>]*w:author="Us"[^>]*>/g)].map((match) =>
      Number(/w:id="(\d+)"/.exec(match[0])![1])
    );
    expect(ours.length).toBeGreaterThan(0);
    expect(Math.min(...ours)).toBeGreaterThan(7);
    // The count holds only this compare's changes.
    const theirs = (xml.match(/w:author="Counterparty"/g) ?? []).length;
    expect(result.revisionCount).toBeLessThan(theirs + ours.length);
  });

  test('a restored deletion mid-word stays deleted, with the text inserted after it', () => {
    const original = buildDocx({
      body: p(`${r('The fee is ')}${del(1, dr('not '))}${r('refundable.')}`),
    });
    const revised = buildDocx({ body: p(r('The fee is not refundable.')) });
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    expectViews(result.bytes, original, revised);
    expect(markup(mainPart(packageOf(result.bytes)))[0]).toBe(
      'The fee is |[-Counterparty]not |[+Us]not |refundable.'
    );
  });

  test('a paragraph mark the original deletes splits the merged paragraph back', () => {
    const original = buildDocx({
      body: [
        p(`${r('First part')}${del(2, dr(' of a sentence'))}`, markDel(1)),
        p(r('and its end.')),
      ].join(''),
    });
    const revised = buildDocx({ body: p(r('First part and its new end.')) });
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    expectViews(result.bytes, original, revised);
    const lines = markup(mainPart(packageOf(result.bytes)));
    expect(lines[0]).toEndWith('¶[-Counterparty]');
  });

  test('keeps revisions in headers, footnotes, and inside a hyperlink', () => {
    const header = p(`${r('Draft ')}${ins(11, r('for signature'))}`);
    const link = `<w:hyperlink r:id="rIdLink">${r('the ')}${ins(31, r('public '))}${r('portal')}</w:hyperlink>`;
    const original: DocSpec = {
      body: p(`${r('Visit ')}${link}${r(' today.')}<w:r><w:footnoteReference w:id="1"/></w:r>`),
      headers: { default: header, first: undefined, even: undefined },
      footnotes: { 1: 'NOTE' },
      hyperlinks: { rIdLink: 'https://example.com/' },
    };
    const originalBytes = withNoteRuns(
      buildDocx(original),
      `${r(' See ')}${del(21, dr('the old '))}${r('schedule.')}`
    );
    const revised: DocSpec = {
      body: p(
        `${r('Visit ')}<w:hyperlink r:id="rIdLink">${r('the portal')}</w:hyperlink>${r(' now.')}<w:r><w:footnoteReference w:id="1"/></w:r>`
      ),
      headers: { default: p(r('Draft for signature')), first: undefined, even: undefined },
      footnotes: { 1: 'See the old schedule.' },
      hyperlinks: { rIdLink: 'https://example.com/' },
    };
    const revisedBytes = buildDocx(revised);
    const result = compareDocuments(originalBytes, revisedBytes, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    const pkg = packageOf(result.bytes);
    expectViews(result.bytes, originalBytes, revisedBytes);
    // The link's "public " was their insertion; the revised drops it: our deletion inside theirs.
    const body = serializeOoxmlPart(mainPart(pkg));
    expect(body).toMatch(
      /<w:hyperlink\b[^>]*>(?:(?!<\/w:hyperlink>).)*<w:ins\b[^>]*Counterparty[^>]*><w:del\b[^>]*Us/s
    );
    const parts = [...pkg.parts.values()];
    const headerPart = parts.find((part) => part.root.localName === 'hdr')!;
    expect(markup(headerPart)).toEqual(['Draft |[+Counterparty]for signature']);
    const notes = parts.find((part) => part.root.localName === 'footnotes')!;
    expect(markup(notes).filter((line) => line.includes('schedule'))).toEqual([
      ' See |[-Counterparty]the old |[+Us]the old |schedule.',
    ]);
  });

  test('keeps rows the original inserts and deletes', () => {
    const cell = (content: string) =>
      `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
    const row = (content: string, trPr = '') => `<w:tr>${trPr}${cell(content)}</w:tr>`;
    const table = (rows: string) =>
      `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${rows}</w:tbl>`;
    const original = buildDocx({
      body:
        table(
          [
            row(p(r('Fees'))),
            row(p(ins(2, r('Late fees'))), `<w:trPr><w:ins w:id="1" ${THEM}/></w:trPr>`),
            row(p(del(4, dr('Interest'))), `<w:trPr><w:del w:id="3" ${THEM}/></w:trPr>`),
            row(p(r('Taxes'))),
          ].join('')
        ) + p(r('After.')),
    });
    const revised = buildDocx({
      body:
        table([row(p(r('Fees'))), row(p(r('Late fees'))), row(p(r('Taxes and duties')))].join('')) +
        p(r('After.')),
    });
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    expectViews(result.bytes, original, revised);
    const xml = serializeOoxmlPart(mainPart(packageOf(result.bytes)));
    expect(xml).toMatch(/<w:trPr>(?:(?!<\/w:trPr>).)*<w:ins\b[^>]*Counterparty/s);
    expect(xml).toMatch(/<w:trPr>(?:(?!<\/w:trPr>).)*<w:del\b[^>]*Counterparty/s);
  });

  test('keeps a table the original deletes row by row', () => {
    const deletedRow = (id: number, text: string) =>
      `<w:tr><w:trPr><w:del w:id="${id}" ${THEM}/></w:trPr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${p(del(id + 1, dr(text)))}</w:tc></w:tr>`;
    const table = `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>${deletedRow(1, 'Old fee')}${deletedRow(3, 'Old tax')}</w:tbl>`;
    const original = buildDocx({ body: p(r('Before the table.')) + table + p(r('After it.')) });
    const revised = buildDocx({ body: p(r('Before the table.')) + p(r('After it, revised.')) });
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    expectViews(result.bytes, original, revised);
    const xml = serializeOoxmlPart(mainPart(packageOf(result.bytes)));
    expect(xml.match(/<w:tr\b/g)?.length).toBe(2);
  });

  test('keeps deleted paragraphs next to a table', () => {
    const table = `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${p(r('Cell text.'))}</w:tc></w:tr></w:tbl>`;
    const gone = (id: number, text: string) => p(del(id + 1, dr(text)), markDel(id));
    const original = buildDocx({
      body: gone(1, 'A deleted heading.') + table + gone(3, 'A deleted note.') + p(r('End.')),
    });
    const revised = buildDocx({
      body: table.replace('Cell text.', 'Cell text, revised.') + p(r('End.')),
    });
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    expectViews(result.bytes, original, revised);
    const body = markup(mainPart(packageOf(result.bytes)));
    expect(body[0]).toBe('[-Counterparty]A deleted heading. ¶[-Counterparty]');
    expect(body[2]).toBe('[-Counterparty]A deleted note. ¶[-Counterparty]');
  });

  test('pairs many deleted links past the edit limit of the diff', () => {
    const links = Array.from({ length: 900 }, (_, index) =>
      p(`<w:hyperlink w:anchor="a${index}">${r(`Link ${index}`)}</w:hyperlink>`)
    ).join('');
    const original = buildDocx({ body: p(ins(1, r('Added.'))) + links });
    const revised = buildDocx({ body: p(r('Added.')) });
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    expectViews(result.bytes, original, revised);
  }, 60_000);

  test('refuses a numbering change, which it cannot keep', () => {
    const numPr = `<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/><w:ins w:id="1" ${THEM}/></w:numPr></w:pPr>`;
    const result = keep({ body: p(r('Item.'), numPr) }, { body: p(r('Item, revised.')) });
    expect(result).toMatchObject({
      ok: false,
      code: 'unsupportedContent',
      reason: 'originalRevisions',
    });
  });

  test("keeps revisions in comments and in an earlier section's header", () => {
    const reference = '<w:r><w:commentReference w:id="0"/></w:r>';
    const spec = (body: string, header: string): DocSpec => ({
      body,
      headers: { default: header, first: undefined, even: undefined },
      comments: [{ id: 0, author: 'Reviewer', text: 'COMMENT' }],
    });
    const original = patched(
      headerInFirstSection(
        buildDocx(
          spec(
            p(r('First section.')) + p(`${r('Fees apply.')}${reference}`),
            p(`${r('Draft ')}${ins(11, r('for signature'))}`)
          )
        )
      ),
      'comments',
      (xml) =>
        xml.replace(
          '<w:r><w:t>COMMENT</w:t></w:r>',
          `${r('Check ')}${del(12, dr('the old '))}${r('fee.')}`
        )
    );
    const revised = patched(
      headerInFirstSection(
        buildDocx(
          spec(
            p(r('First section.')) + p(`${r('Fees always apply.')}${reference}`),
            p(r('Draft for signature'))
          )
        )
      ),
      'comments',
      (xml) => xml.replace('COMMENT', 'Check fee.')
    );
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    expectViews(result.bytes, original, revised);
    const parts = [...packageOf(result.bytes).parts.values()];
    const header = parts.find((part) => part.root.localName === 'hdr')!;
    expect(markup(header)).toEqual(['Draft |[+Counterparty]for signature']);
    const comments = parts.find((part) => part.root.localName === 'comments')!;
    // The compare keeps the comments of both documents; the original's keeps its deletion.
    expect(markup(comments)).toContain('Check |[-Counterparty]the old |fee.');
  });

  test('keeps the comments of both documents when no comment has tracked changes', () => {
    const anchored = (id: number, text: string) =>
      `<w:commentRangeStart w:id="${id}"/>${r(text)}<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`;
    const original = buildDocx({
      body: p(`${anchored(0, 'Fees')}${r(' apply ')}${ins(1, r('monthly'))}${r('.')}`),
      comments: [{ id: 0, author: 'Reviewer', text: 'Check the fee.' }],
    });
    const revised = buildDocx({
      body: p(`${anchored(0, 'Fees')}${r(' apply monthly. ')}${anchored(1, 'Taxes')}`),
      comments: [
        { id: 0, author: 'Reviewer', text: 'Check the fee.' },
        { id: 1, author: 'Reviewer', text: 'New comment.' },
      ],
    });
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    expectViews(result.bytes, original, revised);
  });

  test('refuses a deleted paragraph between two tables that the result joins', () => {
    const table = (text: string) =>
      `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${p(r(text))}</w:tc></w:tr></w:tbl>`;
    const result = keep(
      {
        body:
          table('First') + p(del(2, dr('Between.')), markDel(1)) + table('Second') + p(r('End.')),
      },
      { body: table('First') + table('Second') + p(r('End, revised.')) }
    );
    // The result joins the two tables into one, so the paragraph has no place between them.
    expect(result).toMatchObject({
      ok: false,
      code: 'unsupportedContent',
      reason: 'originalRevisions',
    });
  });

  test('keeps run and paragraph formatting records', () => {
    const rPrChange = `<w:rPr><w:b/><w:rPrChange w:id="1" ${THEM}><w:rPr/></w:rPrChange></w:rPr>`;
    const pPrChange = `<w:pPr><w:jc w:val="center"/><w:pPrChange w:id="2" ${THEM}><w:pPr/></w:pPrChange></w:pPr>`;
    const original = buildDocx({
      body: p(`${r('Defined ', rPrChange)}${r('terms apply.')}`, pPrChange),
    });
    const revised = buildDocx({
      body: p(
        `${r('Defined ', '<w:rPr><w:b/></w:rPr>')}${r('terms always apply.')}`,
        '<w:pPr><w:jc w:val="center"/></w:pPr>'
      ),
    });
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    expectViews(result.bytes, original, revised);
    const xml = serializeOoxmlPart(mainPart(packageOf(result.bytes)));
    expect(xml).toMatch(/<w:rPrChange\b[^>]*Counterparty/);
    expect(xml).toMatch(/<w:pPrChange\b[^>]*Counterparty/);
  });

  test('refuses a formatting change on text the original reformats', () => {
    const rPrChange = `<w:rPr><w:b/><w:rPrChange w:id="1" ${THEM}><w:rPr/></w:rPrChange></w:rPr>`;
    const result = keep(
      { body: p(r('Defined terms.', rPrChange)) },
      { body: p(r('Defined terms.', '<w:rPr><w:i/></w:rPr>')) }
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'unsupportedContent',
      reason: 'originalRevisions',
    });
  });

  test('without format detection, keeps a record only where the formatting stays', () => {
    const rPrChange = `<w:rPr><w:b/><w:rPrChange w:id="1" ${THEM}><w:rPr/></w:rPrChange></w:rPr>`;
    const original = { body: p(`${r('Defined ', rPrChange)}${r('terms apply.')}`) };
    const kept = keep(
      original,
      { body: p(`${r('Defined ', '<w:rPr><w:b/></w:rPr>')}${r('terms always apply.')}`) },
      { detectFormatChanges: false }
    );
    if (!kept.ok) throw new Error(kept.message);
    expect(serializeOoxmlPart(mainPart(packageOf(kept.bytes)))).toMatch(
      /<w:b\/><w:rPrChange\b[^>]*Counterparty/
    );
    // Another spelling of the same bold, and a proofing mark, keep the record too.
    const respelled = keep(
      original,
      {
        body: p(
          `${r('Defined ', '<w:rPr><w:b w:val="1"/><w:noProof/></w:rPr>')}${r('terms always apply.')}`
        ),
      },
      { detectFormatChanges: false }
    );
    if (!respelled.ok) throw new Error(respelled.message);
    expect(serializeOoxmlPart(mainPart(packageOf(respelled.bytes)))).toMatch(
      /<w:rPrChange\b[^>]*Counterparty/
    );
    // A style id is exact: another letter case names another style.
    const restyled = keep(
      {
        body: p(
          `${r('Defined ', `<w:rPr><w:rStyle w:val="Strong"/><w:rPrChange w:id="1" ${THEM}><w:rPr/></w:rPrChange></w:rPr>`)}${r('terms apply.')}`
        ),
      },
      {
        body: p(
          `${r('Defined ', '<w:rPr><w:rStyle w:val="strong"/></w:rPr>')}${r('terms apply.')}`
        ),
      },
      { detectFormatChanges: false }
    );
    expect(restyled).toMatchObject({ ok: false, reason: 'originalRevisions' });
    // An untracked italic in place of their bold would credit our formatting to them.
    const changed = keep(
      original,
      { body: p(`${r('Defined ', '<w:rPr><w:i/></w:rPr>')}${r('terms apply.')}`) },
      { detectFormatChanges: false }
    );
    expect(changed).toMatchObject({
      ok: false,
      code: 'unsupportedContent',
      reason: 'originalRevisions',
    });
  });

  test('refuses moves, which it cannot keep', () => {
    const moved = `<w:moveFromRangeStart w:id="1" w:name="move1" ${THEM}/><w:moveFrom w:id="2" ${THEM}>${dr('Moved.')}</w:moveFrom><w:moveFromRangeEnd w:id="1"/>`;
    const result = keep(
      { body: p(`${r('Start. ')}${moved}`) + p(r('End.')) },
      { body: p(r('Start.')) + p(r('End.')) }
    );
    expect(result).toMatchObject({
      ok: false,
      code: 'unsupportedContent',
      reason: 'originalRevisions',
    });
  });

  test('with no differences, the original comes back unchanged', () => {
    const original = buildDocx({ body: markupBody });
    const revised = buildDocx({
      body: [
        p(r('The term is twelve months and renews yearly.')),
        p(r('Payment is due in sixty days.')),
        p(r('A new clause from the counterparty.')),
        p(r('The last clause stays unchanged.')),
      ].join(''),
    });
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    expect(result).toMatchObject({ changed: false, revisionCount: 0 });
    expect(result.bytes).toBe(original);
  });

  test("keeps an earlier round of the same author's changes apart from the new ones", () => {
    const earlier = `w:author="Us" w:date="2026-11-01T10:00:00Z"`;
    const original = buildDocx({
      body: p(
        `${r('Notice is given ')}<w:ins w:id="1" ${earlier}>${r('in writing ')}</w:ins>${ins(2, r('by email '))}${r('to the buyer.')}`
      ),
    });
    const revised = buildDocx({ body: p(r('Notice is given in writing to the buyer.')) });
    const result = compareDocuments(original, revised, {
      authorName: 'Us',
      date: DATE,
      keepOriginalRevisions: true,
    });
    if (!result.ok) throw new Error(result.message);
    const out = mainPart(packageOf(result.bytes));
    expect(markup(out)[0]).toContain('[+Counterparty -Us]by email');
    expect(plain(decided(out, 'acceptAllRevisions'))).toEqual([
      'Notice is given in writing to the buyer.',
    ]);
    // The earlier round keeps its own date and id, apart from this compare's changes.
    const xml = serializeOoxmlPart(out);
    expect(xml).toMatch(/<w:ins\b(?=[^>]*w:id="1")(?=[^>]*w:date="2026-11-01T10:00:00Z")[^>]*>/);
  });

  test('an original without tracked changes compares as without the option', () => {
    const base = { body: p(r('Plain text.')) };
    const next = { body: p(r('Plain new text.')) };
    const kept = keep(base, next);
    const plainCompare = compareDocuments(buildDocx(base), buildDocx(next), {
      authorName: 'Us',
      date: DATE,
    });
    if (!kept.ok || !plainCompare.ok) throw new Error('refused');
    expect(kept.revisionCount).toBe(plainCompare.revisionCount);
    expect(markup(mainPart(packageOf(kept.bytes)))).toEqual(
      markup(mainPart(packageOf(plainCompare.bytes)))
    );
  });

  test('without the option the original tracked changes are accepted', () => {
    const result = compareDocuments(
      buildDocx({ body: markupBody }),
      buildDocx({ body: p(r('Short.')) }),
      { authorName: 'Us', date: DATE }
    );
    if (!result.ok) throw new Error(result.message);
    expect(serializeOoxmlPart(mainPart(packageOf(result.bytes)))).not.toContain('Counterparty');
  });

  test('a value that is not a boolean refuses with invalidOptions', () => {
    const result = compareDocuments(
      buildDocx({ body: markupBody }),
      buildDocx({ body: p(r('x')) }),
      {
        keepOriginalRevisions: 'yes' as unknown as boolean,
      }
    );
    expect(result).toMatchObject({ ok: false, code: 'invalidOptions' });
  });
});

test('a deletion stays on its own side of comment and bookmark boundaries', () => {
  for (const bookmark of [true, false]) {
    for (const inside of [true, false]) {
      const start = bookmark
        ? '<w:bookmarkStart w:id="1" w:name="demo"/>'
        : '<w:commentRangeStart w:id="1"/>';
      const end = bookmark
        ? '<w:bookmarkEnd w:id="1"/>'
        : '<w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>';
      const comments = bookmark ? [] : [{ id: 1, author: 'Other', text: 'Check old and after' }];
      const result = keep(
        {
          body: p(
            r('before ') +
              (inside ? del(3, dr('gone ') + start + dr('old ')) : start + del(3, dr('old '))) +
              r('after') +
              end +
              del(4, dr('outside')) +
              r(' end')
          ),
          comments,
        },
        { body: p(r('before after end !')) }
      );
      if (!result.ok) throw new Error(result.message);
      const xml = serializeOoxmlPart(
        decided(mainPart(packageOf(result.bytes)), 'rejectAllRevisions', 'Us')
      );
      const positions = [
        ...(inside ? ['gone '] : []),
        bookmark ? 'bookmarkStart' : 'commentRangeStart',
        'old ',
        'after',
        bookmark ? 'bookmarkEnd' : 'commentRangeEnd',
        'outside',
      ].map((s) => xml.indexOf(s));
      expect(positions.every((i) => i >= 0)).toBe(true);
      expect(positions).toEqual([...positions].sort((a, b) => a - b));
    }
  }
});

test('only color values ignore the case of hex digits', () => {
  for (const property of ['rStyle', 'color']) {
    const original = p(
      r(
        'hello',
        `<w:rPr><w:${property} w:val="ABCDEF"/><w:rPrChange w:id="1" ${THEM}><w:rPr><w:b/></w:rPr></w:rPrChange></w:rPr>`
      )
    );
    const revised = p(r('hello', `<w:rPr><w:${property} w:val="abcdef"/></w:rPr>`));
    const result = keep({ body: original }, { body: revised }, { detectFormatChanges: false });
    if (property === 'color') expect(result.ok).toBe(true);
    else expect(result).toMatchObject({ ok: false, reason: 'originalRevisions' });
  }
});

test('uses gaps when a revision already has the maximum export id', () => {
  const original = buildDocx({
    body: p(ins(0, r('Keep ')) + ins(2147483647, r('Cat one dog two mouse three'))),
  });
  const revised = buildDocx({ body: p(r('Keep Cow one pig two donkey three')) });
  const result = compareDocuments(original, revised, {
    authorName: 'Us',
    keepOriginalRevisions: true,
  });
  if (!result.ok) throw new Error(result.message);
  expectViews(result.bytes, original, revised);
  expect(serializeOoxmlPart(mainPart(packageOf(result.bytes)))).toContain('w:id="2147483647"');
});
