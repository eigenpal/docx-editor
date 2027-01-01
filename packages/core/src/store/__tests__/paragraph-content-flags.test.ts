import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI, type OoxmlElement } from '../package/ooxml-tree.ts';
import {
  BOOKMARK,
  BREAK,
  CONTROL,
  DRAWING,
  DESCENDANT_ID,
  MOVE_NODE,
  MOVE_START,
  FIELD,
  LINK,
  NESTED_PARAGRAPH,
  paragraphContentFlags,
  paragraphHoldsTabOrDrawing,
  POSITIONAL_TAB,
  RUBY,
  SYMBOL,
} from '../package/paragraph-content-flags.ts';

const ALL_SCANS =
  FIELD |
  BOOKMARK |
  LINK |
  DRAWING |
  NESTED_PARAGRAPH |
  DESCENDANT_ID |
  MOVE_START |
  MOVE_NODE |
  CONTROL |
  BREAK |
  SYMBOL |
  POSITIONAL_TAB |
  RUBY;

function paragraph(inner: string): OoxmlElement {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:x="urn:other"><w:body><w:p>${inner}</w:p></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!result.ok) throw new Error('Invalid fixture');
  const body = result.part.root.children[0];
  const p = body?.kind === 'body' && body.children[0];
  if (!p || p.kind !== 'paragraph') throw new Error('Missing paragraph');
  return p;
}

test('only a paragraph with no relevant descendants can skip all scans', () => {
  const plain = paragraph('<w:pPr/><w:r><w:t>plain text</w:t></w:r>');
  expect(paragraphContentFlags(plain)).toBe(0);
  expect(paragraphContentFlags(paragraph('<w:r><w:ruby/></w:r>'))).toBe(RUBY);
  expect(paragraphContentFlags(plain.children[1]!)).toBe(ALL_SCANS);
  expect(paragraphContentFlags(paragraph('<w:hyperlink w:anchor="here"/>')) & LINK).toBe(LINK);
  expect(paragraphContentFlags(paragraph('<w:bookmarkStart w:name="here" w:id="1"/>'))).toBe(
    BOOKMARK | DESCENDANT_ID
  );
  expect(paragraphContentFlags(paragraph('<w:r><w:fldChar w:fldCharType="end"/></w:r>'))).toBe(
    FIELD
  );
});

// A w:br (CT_Br, §17.3.3.1) can also occur in the result of a
// w:fldSimple (CT_SimpleField, §17.16.19).
test('the break scan includes breaks inside field results', () => {
  const pageBreak = '<w:r><w:br w:type="page"/></w:r>';
  expect(paragraphContentFlags(paragraph(pageBreak))).toBe(BREAK);
  const field = paragraph('<w:fldSimple w:instr="PAGE">' + pageBreak + '</w:fldSimple>');
  expect(paragraphContentFlags(field)).toBe(FIELD | BREAK);
});

// A w:ptab (CT_PTab, §17.3.3.23) can also occur in a link.
test('the deletion scan finds positional tabs, and an ordinary tab does not set it', () => {
  const tab = '<w:r><w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/></w:r>';
  expect(paragraphContentFlags(paragraph(tab))).toBe(POSITIONAL_TAB);
  expect(paragraphContentFlags(paragraph(`<w:hyperlink>${tab}</w:hyperlink>`))).toBe(
    LINK | POSITIONAL_TAB
  );
  expect(paragraphContentFlags(paragraph('<w:r><w:tab/></w:r>'))).toBe(0);
});

// A run w:tab (CT_Empty, §17.3.3.32) is content. A w:tab in w:tabs (CT_TabStop, §17.3.1.37) is
// a stop definition.
test('a tab or a drawing is reported, and a tab stop definition is not', () => {
  const stops = '<w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>';
  for (const body of ['<w:r><w:t>plain</w:t></w:r>', `${stops}<w:r><w:t>plain</w:t></w:r>`])
    expect(paragraphHoldsTabOrDrawing(paragraph(body))).toBe(false);
  for (const body of [
    '<w:r><w:tab/></w:r>',
    `${stops}<w:hyperlink w:anchor="here"><w:r><w:tab/></w:r></w:hyperlink>`,
    '<w:r><w:ptab w:alignment="right" w:relativeTo="margin" w:leader="dot"/></w:r>',
    '<w:r><w:drawing/></w:r>',
    '<w:r/>'.repeat(4096) + '<w:r><w:tab/></w:r>',
  ])
    expect(paragraphHoldsTabOrDrawing(paragraph(body))).toBe(true);
});

test('nested stories, alternate content, and unknown wrappers leave the full scans enabled', () => {
  const outer = paragraph(
    '<w:r><w:pict><w:txbxContent><w:p><w:pPr/><w:fldSimple w:instr="PAGE"/></w:p></w:txbxContent></w:pict></w:r>'
  );
  expect(paragraphContentFlags(outer)).toBe(DRAWING | NESTED_PARAGRAPH | FIELD);
  const alternate = paragraph('<w:r><x:AlternateContent><x:fldChar/></x:AlternateContent></w:r>');
  expect(paragraphContentFlags(alternate)).toBe(DRAWING | FIELD);
  for (const element of ['drawing', 'object', 'pict']) {
    expect(paragraphContentFlags(paragraph(`<w:r><w:${element}/></w:r>`)) & DRAWING).toBe(DRAWING);
  }
});

test('the scan budget cannot turn a late marker into a negative result', () => {
  const long = paragraph('<w:r/>'.repeat(4096) + '<w:fldSimple w:instr="PAGE"/>');
  // The reader saw every element. A paragraph from another source is scanned to the limit.
  expect(paragraphContentFlags(long)).toBe(FIELD);
  expect(paragraphContentFlags(structuredClone(long))).toBe(ALL_SCANS);
});

test('a nested revision or move keeps the corresponding review scan', () => {
  const nested = paragraph('<w:ins w:author="A" w:id="7"><w:r><w:t>text</w:t></w:r></w:ins>');
  expect(paragraphContentFlags(nested) & DESCENDANT_ID).toBe(DESCENDANT_ID);
  const moved = paragraph(
    '<w:moveFromRangeStart w:id="1" w:author="A" w:name="test" w:date="2022-01-01T00:00:00Z"/>'
  );
  expect(paragraphContentFlags(moved) & MOVE_START).toBe(MOVE_START);
  expect(paragraphContentFlags(moved) & MOVE_NODE).toBe(MOVE_NODE);
});

test('a move wrapper or end without a start still needs the move scan', () => {
  for (const kind of ['moveFrom', 'moveTo', 'moveFromRangeEnd', 'moveToRangeEnd']) {
    const node = paragraph(`<w:${kind} w:id="7" w:author="A"/>`);
    const flags = paragraphContentFlags(node);
    expect(flags & MOVE_NODE).toBe(MOVE_NODE);
    expect(flags & MOVE_START).toBe(0);
  }
});

test('the control scan covers typed wrappers, hidden controls and generic local names', () => {
  for (const body of [
    '<w:sdt><w:sdtContent><w:r><w:t>wrapped</w:t></w:r></w:sdtContent></w:sdt>',
    '<w:r><w:rPr><w:vanish/></w:rPr><w:sdt/></w:r>',
    '<x:sdt/>',
  ])
    expect(paragraphContentFlags(paragraph(body)) & CONTROL).toBe(CONTROL);
});

// w:sym (CT_Sym, ECMA-376 Part 1 §17.3.3.30) names a face apart from w:rFonts, so the font
// catalog walks only the paragraphs that hold one.
test('a symbol character anywhere in the paragraph sets the symbol flag', () => {
  expect(paragraphContentFlags(paragraph('<w:r><w:t>plain</w:t></w:r>')) & SYMBOL).toBe(0);
  for (const body of [
    '<w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r>',
    '<w:r><w:rPr><w:vanish/></w:rPr><w:sym w:font="Wingdings" w:char="F04A"/></w:r>',
    '<w:del w:id="1" w:author="A"><w:r><w:sym w:font="Wingdings" w:char="F04A"/></w:r></w:del>',
    '<x:wrap><x:sym/></x:wrap>',
  ])
    expect(paragraphContentFlags(paragraph(body)) & SYMBOL).toBe(SYMBOL);
});

// w:txbxContent (CT_TxbxContent, §20.4.2.38) is a nested story even before it holds a w:p.
test('a text box content with no paragraph still counts as a nested story', () => {
  const empty = paragraph('<w:r><x:wrap><w:txbxContent/></x:wrap><w:t>odd</w:t></w:r>');
  expect(paragraphContentFlags(empty) & NESTED_PARAGRAPH).toBe(NESTED_PARAGRAPH);
});
