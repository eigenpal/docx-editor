// A page break in a paragraph of its own: `insertPageBreak` with `ownParagraph`.
//
// `w:br w:type="page"` (CT_Br, ECMA-376 Part 1 §17.3.3.1, ST_BrType §17.18.4) goes in a new
// paragraph (§17.3.1.22) between the text before the offset and the text after it. In a table
// cell the table splits before the caret row (`w:tbl`, §17.4.37), and the break paragraph goes
// between the two tables. A tracked break marks each new paragraph mark inserted
// (§17.13.5.20), so rejecting it joins the text again.

import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlNode,
  type OoxmlPart,
} from '../package/ooxml-tree.ts';
import { applyTreeOp } from '../store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REVISION = { author: 'Author', date: '2026-12-03T00:00:00Z' };

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function paragraphIds(part: OoxmlPart): string[] {
  const ids: string[] = [];
  const walk = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'paragraph') ids.push(node.id);
    for (const child of node.children) walk(child);
  };
  walk(part.root);
  return ids;
}

function apply(part: OoxmlPart, op: Parameters<typeof applyTreeOp>[1]): OoxmlPart {
  const result = applyTreeOp(part, op);
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const body = (part: OoxmlPart) =>
  serializeOoxmlPart(part)
    .replace(/^.*<w:body>/, '')
    .replace(/<\/w:body>.*$/, '');
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const BREAK = '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
const cell = (text: string, tcPr = '') =>
  `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}${p(text)}</w:tc>`;
const GRID =
  '<w:tblPr><w:tblW w:type="auto" w:w="0"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>';
const table = (...rows: string[]) =>
  `<w:tbl>${GRID}${rows.map((row) => `<w:tr>${row}</w:tr>`).join('')}</w:tbl>`;

describe('a page break in a paragraph of its own', () => {
  test('rejecting a tracked break joins the text again', () => {
    const part = load(p('HelloWorld'));
    const broken = apply(part, {
      op: 'insertPageBreak',
      paragraphId: paragraphIds(part)[0]!,
      offset: 5,
      ownParagraph: true,
      revision: REVISION,
    });
    expect(paragraphIds(broken)).toHaveLength(3);
    const rejected = apply(broken, { op: 'rejectAllRevisions' });
    expect(body(rejected)).toBe(
      '<w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:t>World</w:t></w:r></w:p>'
    );
  });

  test('refuses run properties without its own paragraph', () => {
    const part = load(p('Hello'));
    const result = applyTreeOp(part, {
      op: 'insertPageBreak',
      paragraphId: paragraphIds(part)[0]!,
      offset: 5,
      runProperties: [{ localName: 'b' }],
    });
    expect(result).toMatchObject({ ok: false, reason: 'invalidArgs' });
  });
});

describe('a page break at the start of a paragraph', () => {
  const begin =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>PAGE</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
  const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

  test('keeps the end of a field before the break, outside the field', () => {
    const part = load(
      `<w:p>${begin}<w:r><w:t>1</w:t></w:r></w:p><w:p>${end}<w:r><w:t>After</w:t></w:r></w:p>`
    );
    const second = paragraphIds(part)[1]!;
    const broken = apply(part, {
      op: 'insertPageBreak',
      paragraphId: second,
      offset: 0,
      ownParagraph: true,
    });
    expect(body(broken)).toContain(
      `<w:p>${end}</w:p>${BREAK}<w:p><w:r><w:t>After</w:t></w:r></w:p>`
    );
  });

  test('leaves a bookmark that opens the paragraph with its text', () => {
    const marked =
      '<w:p><w:bookmarkStart w:id="1" w:name="target"/><w:r><w:t>Heading</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>';
    const part = load(p('Before') + marked);
    const heading = paragraphIds(part)[1]!;
    const broken = apply(part, {
      op: 'insertPageBreak',
      paragraphId: heading,
      offset: 0,
      ownParagraph: true,
    });
    expect(body(broken)).toBe(p('Before') + BREAK + marked);
    expect(paragraphIds(broken)[2]).toBe(heading);
  });
});

describe('a page break in a table cell', () => {
  test('in the first row goes before the table, and the table stays whole', () => {
    const part = load(p('Before') + table(cell('A1'), cell('A2')) + p('After'));
    const a1 = paragraphIds(part)[1]!;
    const result = applyTreeOp(part, {
      op: 'insertPageBreak',
      paragraphId: a1,
      offset: 1,
      ownParagraph: true,
    });
    if (!result.ok) throw new Error(result.reason);
    expect(body(result.part)).toBe(
      p('Before') + BREAK + table(cell('A1'), cell('A2')) + p('After')
    );
    expect(result.effect.caret).toEqual({ paragraphId: a1, offset: 1 });
  });

  test('in a later row splits the table before that row', () => {
    const part = load(table(cell('A1'), cell('A2'), cell('A3')) + p('After'));
    const a2 = paragraphIds(part)[1]!;
    const broken = apply(part, {
      op: 'insertPageBreak',
      paragraphId: a2,
      offset: 2,
      ownParagraph: true,
    });
    expect(body(broken)).toBe(
      table(cell('A1')) + BREAK + table(cell('A2'), cell('A3')) + p('After')
    );
    // The moved rows keep their identities.
    expect(paragraphIds(broken)).toContain(a2);
  });

  test('restarts a vertical merge that the split cuts', () => {
    const merged = (text: string, val?: string) =>
      cell(text, val ? `<w:vMerge w:val="${val}"/>` : '<w:vMerge/>');
    const part = load(table(merged('A1', 'restart'), merged('A2'), merged('A3')) + p('After'));
    const a2 = paragraphIds(part)[1]!;
    const broken = apply(part, {
      op: 'insertPageBreak',
      paragraphId: a2,
      offset: 0,
      ownParagraph: true,
    });
    expect(body(broken)).toBe(
      table(merged('A1', 'restart')) +
        BREAK +
        table(merged('A2', 'restart'), merged('A3')) +
        p('After')
    );
  });

  test('in a nested table splits the inner table inside its cell', () => {
    const inner = table(cell('I1'), cell('I2'));
    const part = load(
      `<w:tbl>${GRID}<w:tr><w:tc>${inner}<w:p/></w:tc></w:tr></w:tbl>` + p('After')
    );
    const i2 = paragraphIds(part)[1]!;
    const broken = apply(part, {
      op: 'insertPageBreak',
      paragraphId: i2,
      offset: 0,
      ownParagraph: true,
    });
    expect(body(broken)).toBe(
      `<w:tbl>${GRID}<w:tr><w:tc>${table(cell('I1'))}${BREAK}${table(cell('I2'))}<w:p/></w:tc></w:tr></w:tbl>` +
        p('After')
    );
  });

  test('a tracked break that would split a table is refused and writes nothing', () => {
    const part = load(table(cell('A1'), cell('A2')) + p('After'));
    const result = applyTreeOp(part, {
      op: 'insertPageBreak',
      paragraphId: paragraphIds(part)[1]!,
      offset: 0,
      ownParagraph: true,
      revision: REVISION,
    });
    expect(result).toMatchObject({ ok: false, reason: 'unsupported' });
  });

  test('a tracked break in the first row is a proposed paragraph before the table', () => {
    const part = load(table(cell('A1'), cell('A2')) + p('After'));
    const broken = apply(part, {
      op: 'insertPageBreak',
      paragraphId: paragraphIds(part)[0]!,
      offset: 0,
      ownParagraph: true,
      revision: REVISION,
    });
    expect(body(broken)).toMatch(
      /^<w:p><w:pPr><w:rPr><w:ins [^>]*\/><\/w:rPr><\/w:pPr><w:ins [^>]*><w:r><w:br w:type="page"\/><\/w:r><\/w:ins><\/w:p><w:tbl>/
    );
    expect(body(apply(broken, { op: 'rejectAllRevisions' }))).toBe(body(part));
  });
});
