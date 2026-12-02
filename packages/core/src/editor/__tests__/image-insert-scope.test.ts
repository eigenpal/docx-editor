// The picture insert dry run on the paragraph's scoped part answers what the dry run on the
// whole part answers (issue 2249). A picture insert adds a `w:r` with a `w:drawing` (ECMA-376
// Part 1, 17.3.2.25 and 17.3.3.9) to one paragraph. The cases put containers, ranges, and
// fields across paragraphs: bookmarks (`w:bookmarkStart`, 17.13.6.2), comment ranges
// (`w:commentRangeStart`, 17.13.4.4), content controls (`w:sdt`, 17.5.2.29 to 17.5.2.32),
// hyperlinks (17.16.22), complex fields (`w:fldChar`, 17.16.18), and table cells.
import { describe, expect, test } from 'bun:test';
import { readOoxmlPackage } from '../../store/package/ooxml-package.ts';
import type { OoxmlNode, OoxmlPart } from '../../store/package/ooxml-tree.ts';
import { insertImageRefusal } from '../../store/store/tree-package-images.ts';
import { scopedInsertImageRefusal } from '../../store/store/insert-image-scope.ts';
import { docx, picture } from './embedded-object-fixtures.ts';

const t = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const p = (inner: string) => `<w:p>${inner}</w:p>`;
const fld = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const instr = '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>';

const documents: [string, string][] = [
  [
    'a bookmark across paragraphs',
    p(`${t('One ')}<w:bookmarkStart w:id="1" w:name="b"/>${t('two')}`) +
      p(`${t('three')}<w:bookmarkEnd w:id="1"/>${t(' four')}`),
  ],
  [
    'a comment range across paragraphs',
    p(`${t('One ')}<w:commentRangeStart w:id="1"/>${t('two')}`) +
      p(`${t('three')}<w:commentRangeEnd w:id="1"/>${t(' four')}`),
  ],
  [
    'a block content control and a locked run control',
    `<w:sdt><w:sdtPr><w:lock w:val="contentLocked"/></w:sdtPr><w:sdtContent>${p(t('Locked'))}</w:sdtContent></w:sdt>` +
      p(
        `${t('A ')}<w:sdt><w:sdtPr><w:dataBinding w:storeItemID="{1}" w:xpath="/a"/></w:sdtPr><w:sdtContent>${t('bound')}</w:sdtContent></w:sdt>${t(' B')}`
      ),
  ],
  [
    'a hyperlink and a simple field',
    p(
      `${t('A ')}<w:hyperlink w:anchor="x">${t('link')}</w:hyperlink><w:fldSimple w:instr=" PAGE ">${t('1')}</w:fldSimple>${t(' B')}`
    ),
  ],
  [
    'a complex field in one paragraph, and one across paragraphs',
    p(`${t('A ')}${fld('begin')}${instr}${fld('separate')}${t('1')}${fld('end')}${t(' B')}`) +
      p(`${t('C ')}${fld('begin')}${instr}${fld('separate')}${t('2')}`) +
      p(`${t('3')}${fld('end')}${t(' D')}`),
  ],
  [
    'a table cell',
    '<w:tbl><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>' +
      `${p(`${t('Cell ')}${t('text')}`)}</w:tc></w:tr></w:tbl>${p(t('After'))}`,
  ],
];

function paragraphsOf(part: OoxmlPart): string[] {
  const ids: string[] = [];
  const walk = (node: OoxmlNode) => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'paragraph') ids.push(node.id);
    for (const child of node.children) walk(child);
  };
  walk(part.root);
  return ids;
}

test('a replaced drawing: the scoped dry run agrees with the whole part', () => {
  const drawingRun = (id: string) => picture.replace('<wp:docPr id="9"', `<wp:docPr id="${id}"`);
  const paragraphs =
    p(`${t('Before ')}<w:r>${drawingRun('11')}</w:r>${t(' after')}`) + p(t('Other'));
  const loaded = readOoxmlPackage(docx([], { paragraphs }));
  if (!loaded.ok) throw new Error(loaded.reason);
  const part = loaded.package.parts.get('/word/document.xml')!;
  const drawings: string[] = [];
  const walk = (node: OoxmlNode) => {
    if (node.kind === 'textValue') return;
    if (node.kind === 'drawing') drawings.push(node.id);
    for (const child of node.children) walk(child);
  };
  walk(part.root);
  expect(drawings.length).toBeGreaterThan(0);
  for (const paragraphId of paragraphsOf(part))
    for (let offset = 0; offset <= 10; offset += 1)
      for (const replaceDrawingNodeId of drawings) {
        const input = { paragraphId, offset, replaceDrawingNodeId };
        expect({ offset, answer: scopedInsertImageRefusal(part, input) }).toEqual({
          offset,
          answer: insertImageRefusal(part, input),
        });
      }
});

describe('the scoped picture insert dry run agrees with the whole part', () => {
  for (const [name, paragraphs] of documents)
    test(name, () => {
      const loaded = readOoxmlPackage(docx([], { paragraphs }));
      if (!loaded.ok) throw new Error(loaded.reason);
      const part = loaded.package.parts.get('/word/document.xml')!;
      let checked = 0;
      for (const paragraphId of paragraphsOf(part))
        for (let offset = 0; offset <= 16; offset += 1)
          for (const revision of [
            undefined,
            { author: 'Reviewer', date: '2000-01-01T00:00:00Z' },
          ]) {
            const input = { paragraphId, offset, ...(revision ? { revision } : {}) };
            expect({
              paragraphId,
              offset,
              tracked: !!revision,
              answer: scopedInsertImageRefusal(part, input),
            }).toEqual({
              paragraphId,
              offset,
              tracked: !!revision,
              answer: insertImageRefusal(part, input),
            });
            checked += 1;
          }
      expect(checked).toBeGreaterThan(0);
    });
});
