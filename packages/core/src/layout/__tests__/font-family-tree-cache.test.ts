import {
  createEastAsianLanguageFontScanner,
  eastAsianLanguageFontFamilies,
} from '../east-asian-font-families.ts';
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createFontFamilyTreeCache } from '../font-family-tree-cache.ts';

function root(body: string) {
  const parsed = readOoxmlPart(
    `<w:body xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${body}</w:body>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!parsed.ok) throw new Error('Invalid fixture');
  return parsed.part.root;
}

test('editing one paragraph does not inspect thousands of unchanged font subtrees', () => {
  let inspected = 0;
  const scan = createFontFamilyTreeCache((node) => {
    inspected++;
    return {
      families: node.kind === 'paragraph' ? ['Calibri'] : [],
    };
  });
  const original = root('<w:p><w:r><w:t>text</w:t></w:r></w:p>'.repeat(3000));
  const before = scan([original], { key: 'theme' });
  expect(before).toEqual(['Calibri']);
  expect(inspected).toBeGreaterThan(3000);
  const replacement = root('<w:p><w:r><w:t>changed</w:t></w:r></w:p>').children[0]!;
  const edited = { ...original, children: [replacement, ...original.children.slice(1)] };
  inspected = 0;
  expect(scan([edited], { key: 'theme' })).toEqual(['Calibri']);
  expect(inspected).toBeLessThanOrEqual(4);
  inspected = 0;
  scan([edited], { key: 'theme' });
  expect(inspected).toBe(0);
});

test('changed font context invalidates discovery on otherwise unchanged nodes', () => {
  const scan = createFontFamilyTreeCache((node, context: { key: string }) => ({
    families: node.kind === 'paragraph' ? [context.key] : [],
  }));
  const document = root('<w:p/>');
  expect(scan([document], { key: 'Chinese Body' })).toEqual(['Chinese Body']);
  expect(scan([document], { key: 'Japanese Body' })).toEqual(['Japanese Body']);
  expect(scan([document], { key: 'Chinese Body' })).toEqual(['Chinese Body']);
});

test('small subtrees keep no entry but still answer after an edit elsewhere', () => {
  let inspected = 0;
  const scan = createFontFamilyTreeCache((node) => {
    inspected++;
    const font = node.localName === 'rFonts' ? node.attributes[0]?.value : undefined;
    return { families: font ? [font] : [] };
  });
  // Run properties hold only leaves, so the scan keeps no entry for them; the paragraph
  // above them keeps one.
  const styled = '<w:p><w:r><w:rPr><w:rFonts w:ascii="Gill Sans"/></w:rPr><w:t>a</w:t></w:r></w:p>';
  const original = root(styled + '<w:p><w:r><w:t>b</w:t></w:r></w:p>'.repeat(200));
  expect(scan([original], { key: 'theme' })).toEqual(['Gill Sans']);
  const replacement = root('<w:p><w:r><w:t>c</w:t></w:r></w:p>').children[0]!;
  const edited = { ...original, children: [...original.children.slice(0, -1), replacement] };
  inspected = 0;
  expect(scan([edited], { key: 'theme' })).toEqual(['Gill Sans']);
  // The edited paragraph and its root, not the 200 unchanged paragraphs.
  expect(inspected).toBeLessThanOrEqual(6);
});

test('one-shot font discovery keeps the live order across stories and nested cells', () => {
  const paragraph = (face: string) =>
    `<w:p><w:r><w:rPr><w:rFonts w:eastAsia="${face}"/></w:rPr><w:t>東京</w:t></w:r></w:p>`;
  const table = (content: string) =>
    `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl>`;
  const roots = [
    root(paragraph('First') + table(paragraph('Cell') + table(paragraph('Nested')))),
    root(paragraph('Last')),
  ];
  const theme = { major: null, minor: null };
  const live = createEastAsianLanguageFontScanner()(roots, null, theme);
  expect(live).toEqual(['Last', 'Nested', 'Cell', 'First']);
  expect(eastAsianLanguageFontFamilies(roots, null, theme)).toEqual(live);
});

test('font discovery uses the table header style across row and cell controls', () => {
  const style = readOoxmlPart(
    '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:style w:type="table" w:styleId="Labels">' +
      '<w:rPr><w:rFonts w:eastAsia="BodyFace"/></w:rPr>' +
      '<w:tblStylePr w:type="firstRow"><w:rPr><w:rFonts w:eastAsia="HeaderFace"/></w:rPr></w:tblStylePr>' +
      '</w:style></w:styles>',
    { name: '/word/styles.xml', contentType: 'application/xml' }
  );
  if (!style.ok) throw new Error('Invalid style');
  const wrap = (value: string) => `<w:sdt><w:sdtContent>${value}</w:sdtContent></w:sdt>`;
  const text = '<w:p><w:r><w:t>東京</w:t></w:r></w:p>';
  const mark = '<w:pPr><w:rPr><w:rFonts w:eastAsia="MarkOnly"/></w:rPr></w:pPr>';
  const cell = '<w:tc>' + text + text.replace('<w:p>', '<w:p>' + mark) + '</w:tc>';
  const body = root(
    '<w:tbl><w:tblPr><w:tblStyle w:val="Labels"/><w:tblLook w:firstRow="1"/></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
      wrap('<w:tr><w:trPr><w:tblHeader/></w:trPr>' + wrap(cell) + '</w:tr>') +
      '<w:tr>' +
      cell +
      '</w:tr></w:tbl>'
  );
  const table = body.children[0]!;
  if (table.kind !== 'table') throw new Error('Missing table');
  const theme = { major: null, minor: null };
  const scan = createEastAsianLanguageFontScanner();
  expect(scan.warmTableRows(table, 1, 2, style.part.root, theme)).toBe(2);
  expect(scan([body], style.part.root, theme)).toEqual(['BodyFace', 'HeaderFace']);
  expect(eastAsianLanguageFontFamilies([body], style.part.root, theme)).toEqual([
    'BodyFace',
    'HeaderFace',
  ]);
});
