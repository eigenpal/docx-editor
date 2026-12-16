import { expect, test } from 'bun:test';
import { readOoxmlPart, WML_NAMESPACE_URI as W } from '@docx-editor.dev/core/store';
import { buildNumberingIndex } from '../numbering-index.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { resolveStoryListItems } from '../list-resolve.ts';
import { listItemReferenceNumber } from '../list-reference-number.ts';
import { paragraphFragmentsOf } from '../semantic-records.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { storyBlocks } from '../story-roots.ts';

function read(name: string, xml: string) {
  const loaded = readOoxmlPart(xml, { name: `/word/${name}.xml`, contentType: 'app/xml' });
  if (!loaded.ok) throw Error(loaded.reason);
  return loaded.part;
}

const lang = (tag: string) => `<w:rPr><w:lang w:val="${tag}"/></w:rPr>`;
const item = (mark = '', level = 0) =>
  `<w:p><w:pPr><w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="1"/></w:numPr>` +
  `<w:tabs><w:tab w:val="left" w:pos="2400"/></w:tabs>${mark}</w:pPr>` +
  `<w:r>${lang('en-US')}<w:t>Label</w:t></w:r></w:p>`;

function resolve(body: string, options: { level?: string; legal?: boolean; cell?: string } = {}) {
  const numberingIndex = buildNumberingIndex(
    read(
      'numbering',
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="1">` +
        '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="ordinal"/><w:lvlText w:val="%1"/>' +
        '<w:pPr><w:tabs><w:tab w:val="num" w:pos="720"/></w:tabs><w:ind w:left="720" w:hanging="300"/></w:pPr>' +
        (options.level ? lang(options.level) : '') +
        '</w:lvl>' +
        '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/>' +
        (options.legal ? '<w:isLgl/>' : '') +
        '<w:lvlText w:val="1st (%1/%2)"/></w:lvl>' +
        '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num></w:numbering>'
    ).root
  );
  const styleCascade = buildStyleCascadeTable(
    read(
      'styles',
      `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault>${lang('pl-PL')}</w:rPrDefault></w:docDefaults>` +
        `<w:style w:type="table" w:styleId="Table">${options.cell ? lang(options.cell) : ''}</w:style></w:styles>`
    ).root
  );
  const part = read('document', `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`);
  const items = [
    ...resolveStoryListItems(storyBlocks(part), numberingIndex, styleCascade).values(),
  ];
  const layout = layoutSemanticDocument(part, 1, {
    numberingIndex,
    styleCascade,
    measurer: createFixedMeasurer(6, 14),
    geometry: { width: 400, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
  });
  const paragraphs = paragraphFragmentsOf(layout.pages[0]!).filter((f) => f.marker);
  return { items, paragraphs };
}

test('the marker language sets the width before the numbering tab chooses a stop', () => {
  const { paragraphs } = resolve(
    item() + item(lang('en-GB')) + item(lang('DE-at')) + item(lang('pl'))
  );
  expect(paragraphs.map((p) => p.marker?.text)).toEqual(['1.', '2nd', '3.', '4.']);
  // Two glyphs fit in 15 pt. Three need the next tab at 120 pt.
  expect(paragraphs.map((p) => p.lines[0]!.spans[0]!.box.x)).toEqual([36, 120, 36, 36]);
});

test('the level overrides the mark, and references use the same ordinal', () => {
  const { items } = resolve(item(lang('de-DE')) + item(), { level: 'fr-CA' });
  expect(items.map((i) => i.markerText)).toEqual(['1er', '2e']);
  expect(items.map((i) => listItemReferenceNumber(i, true))).toEqual(['1er', '2e']);
});

test('only placeholders use the ordinal format, and legal numbering still forces decimal', () => {
  const body = item() + item('', 1);
  const nested = resolve(body).items[1]!;
  expect(nested.markerText).toBe('1st (1./1)');
  expect(listItemReferenceNumber(nested, false)).toBe(nested.markerText);
  expect(resolve(body, { legal: true }).items[1]?.markerText).toBe('1st (1/1)');
});

test('a table style can change the ordinal without changing the counter', () => {
  const body =
    '<w:tbl><w:tblPr><w:tblStyle w:val="Table"/></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="5200"/></w:tblGrid><w:tr><w:tc>' +
    item() +
    '</w:tc></w:tr></w:tbl>' +
    item();
  const { paragraphs } = resolve(body, { cell: 'fr-FR' });
  expect(paragraphs.map((p) => p.marker?.text)).toEqual(['1er', '2.']);
});
