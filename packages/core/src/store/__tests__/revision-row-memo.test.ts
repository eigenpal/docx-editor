import { expect, test } from 'bun:test';
import { containsRangeCache, subtreeSitesCache } from '../store/revision-subtree-cache.ts';
import { readOoxmlPart, type OoxmlElement } from '../index.ts';
import { collectRevisionSites, collectRevisionSitesTransient } from '../store/tree-op-revisions.ts';
import { applyTreeOp } from '../store/tree-ops.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
test('row revision memos preserve classifications across edits and history', () => {
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body><w:tbl>
    <w:tblPr/><w:tr><w:trPr><w:ins w:id="1" w:author="A"/></w:trPr><w:tc>
    <w:tcPr><w:cellIns w:id="2" w:author="A"/></w:tcPr>
    <w:p><w:r><w:t>Editable</w:t></w:r></w:p></w:tc></w:tr>
    <w:tr><w:tc><w:p><w:pPr><w:rPr><w:del w:id="3" w:author="A"/></w:rPr></w:pPr>
    <w:ins w:id="4" w:author="A"><w:del w:id="5" w:author="B"><w:r><w:delText>Nested</w:delText></w:r></w:del></w:ins>
    </w:p></w:tc></w:tr></w:tbl></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw Error(parsed.reason);
  const before = parsed.part;
  const body = before.root.children.find((n) => n.kind === 'body')! as OoxmlElement;
  const table = body.children.find((n) => n.kind === 'table')! as OoxmlElement;
  const row = table.children.find((n) => n.kind === 'tableRow')! as OoxmlElement;
  const cell = row.children.find((n) => n.kind === 'tableCell')! as OoxmlElement;
  const paragraph = cell.children.find((n) => n.kind === 'paragraph')!;
  const cold = collectRevisionSitesTransient(before);
  expect(cold.length).toBeGreaterThan(3);
  expect(collectRevisionSites(before)).toEqual(cold);
  const edited = applyTreeOp(before, {
    op: 'insertText',
    paragraphId: paragraph.id,
    offset: 0,
    text: 'X',
  });
  if (!edited.ok) throw Error(edited.reason);
  for (const part of [edited.part, before, edited.part])
    expect(collectRevisionSites(part)).toEqual(collectRevisionSitesTransient(part));
});

test('an empty revision read prepares unchanged rows for the first edit', () => {
  const row = '<w:tr><w:tc><w:p><w:r><w:t>Text</w:t></w:r></w:p></w:tc></w:tr>';
  const read = (extra: string) => {
    const result = readOoxmlPart(
      `<w:document xmlns:w="${W}"><w:body><w:tbl>${row}${row}</w:tbl><w:p>${extra}</w:p></w:body></w:document>`,
      { name: '/word/document.xml', contentType: 'app/xml' }
    );
    if (!result.ok) throw Error(result.reason);
    return result.part;
  };
  const plain = read('');
  const body = plain.root.children.find((n) => n.kind === 'body')!;
  const table = body.children.find((n) => n.kind === 'table')!;
  const rows = table.children.filter((n) => n.kind === 'tableRow');
  expect(rows.length).toBe(2);
  expect(collectRevisionSitesTransient(plain)).toEqual([]);
  expect(subtreeSitesCache.has(table)).toBe(false);
  expect(collectRevisionSites(plain)).toEqual([]);
  for (const node of [table, ...rows]) {
    expect(subtreeSitesCache.get(node)).toEqual([]);
    expect(containsRangeCache.get(node)).toBe(false);
  }
  const marked = read('<w:ins w:id="1" w:author="A"><w:r><w:t>x</w:t></w:r></w:ins>');
  const paragraph = marked.root.children.find((n) => n.kind === 'body')!.children.at(-1)!;
  const changed = { ...body, children: [table, paragraph] };
  const root = { ...plain.root, children: [changed] } as OoxmlElement;
  expect(collectRevisionSites({ ...plain, root })).toEqual(collectRevisionSites(marked));
  expect(collectRevisionSites(marked)).toHaveLength(1);
  expect(collectRevisionSites(plain)).toEqual([]);
});

test('a wrapped table retains its row checks across the first edit outside the control', () => {
  const row = '<w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr>';
  const control = (xml: string) => `<w:sdt><w:sdtPr/><w:sdtContent>${xml}</w:sdtContent></w:sdt>`;
  const wrapped = control(`<w:tbl>${row}${control(row)}</w:tbl>`);
  const parsed = readOoxmlPart(
    `<w:document xmlns:w="${W}"><w:body>${wrapped}<w:p/></w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!parsed.ok) throw Error(parsed.reason);
  const part = parsed.part;
  const body = part.root.children.find((n) => n.kind === 'body')!;
  const paragraph = body.children.find((n) => n.kind === 'paragraph')!;
  const blocks: OoxmlElement[] = [];
  function inspect(node: OoxmlElement) {
    if (node.kind === 'table' || node.kind === 'tableRow') blocks.push(node);
    for (const child of node.children) if (child.kind !== 'textValue') inspect(child);
  }
  inspect(part.root);
  expect(blocks.map((n) => n.kind)).toEqual(['table', 'tableRow', 'tableRow']);
  expect(collectRevisionSites(part)).toEqual([]);
  for (const node of blocks) {
    expect(subtreeSitesCache.get(node)).toEqual([]);
    expect(containsRangeCache.get(node)).toBe(false);
  }
  const edited = applyTreeOp(part, {
    op: 'insertText',
    paragraphId: paragraph.id,
    offset: 0,
    text: 'a',
  });
  if (!edited.ok) throw Error(edited.reason);
  expect(collectRevisionSites(edited.part)).toEqual([]);
});
