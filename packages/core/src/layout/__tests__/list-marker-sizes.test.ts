// An edit renumbers every later item of a list (`w:num`, CT_Num, ECMA-376 Part 1 §17.9.15). The
// paragraph and the numbering level of each item stay, so its face is resolved once and each
// label is measured once per face and measurer.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement, type OoxmlPart } from '@docx-editor.dev/core/store';
import { registerListGeometry, listLayoutToken } from '../list-marker-reuse.ts';
import { resolveStoryListItems } from '../list-resolve.ts';
import { buildNumberingIndex } from '../numbering-index.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { TextMeasurer } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
function load(xml: string, name: string): OoxmlPart {
  const result = readOoxmlPart(xml, { name, contentType: 'app/xml' });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const item = (mark = '') =>
  '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' +
  `${mark ? `<w:rPr>${mark}</w:rPr>` : ''}</w:pPr><w:r><w:t>Item</w:t></w:r></w:p>`;
const paragraphs = (...items: string[]): readonly OoxmlElement[] => {
  const part = load(
    `<w:document xmlns:w="${W}"><w:body>${items.join('')}</w:body></w:document>`,
    '/word/document.xml'
  );
  const body = part.root.children[0] as OoxmlElement;
  return body.children.filter((child): child is OoxmlElement => child.kind === 'paragraph');
};
const numbering = () =>
  buildNumberingIndex(
    load(
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
        '<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>' +
        '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
      '/word/numbering.xml'
    ).root as OoxmlElement
  );

/** A measurer that notes the text and the size of each face it measures. */
function countingMeasurer(): { measurer: TextMeasurer; measured: string[] } {
  const fixed = createFixedMeasurer(6, 14);
  const measured: string[] = [];
  const measurer: TextMeasurer = {
    ...fixed,
    measure(text, style) {
      measured.push(`${text}@${style.fontSizePt}`);
      return fixed.measure(text, style);
    },
  };
  return { measurer, measured };
}

test('a renumbered item measures only the label the list did not show before', () => {
  const index = numbering();
  const all = paragraphs(...Array.from({ length: 6 }, () => item()));
  const { measurer, measured } = countingMeasurer();
  registerListGeometry(resolveStoryListItems(all.slice(1), index, undefined), measurer);
  expect([...new Set(measured)]).toEqual(['1.@10', '2.@10', '3.@10', '4.@10', '5.@10']);
  expect(measured).toHaveLength(new Set(measured).size * (measured.length / 5));
  measured.length = 0;
  const renumbered = resolveStoryListItems(all, index, undefined);
  registerListGeometry(renumbered, measurer);
  expect([...new Set(measured)]).toEqual(['6.@10']);
  expect([...renumbered.values()].map((entry) => entry.markerText)).toEqual([
    '1.',
    '2.',
    '3.',
    '4.',
    '5.',
    '6.',
  ]);
});

test('faces of other sizes and other measurers do not share a label', () => {
  const index = numbering();
  const all = paragraphs(item(), item('<w:sz w:val="40"/>'), item());
  const { measurer, measured } = countingMeasurer();
  registerListGeometry(resolveStoryListItems(all, index, undefined), measurer);
  expect([...new Set(measured)]).toEqual(['1.@10', '2.@20', '3.@10']);
  const other = countingMeasurer();
  registerListGeometry(resolveStoryListItems(all.slice(1), index, undefined), other.measurer);
  expect([...new Set(other.measured)]).toEqual(['1.@20', '2.@10']);
});

test('an equal size gives the same key, and a wider label gives another one', () => {
  const index = numbering();
  const all = paragraphs(...Array.from({ length: 11 }, () => item()));
  const { measurer } = countingMeasurer();
  const before = resolveStoryListItems(all.slice(1), index, undefined);
  registerListGeometry(before, measurer);
  const after = resolveStoryListItems(all, index, undefined);
  registerListGeometry(after, measurer);
  const keys = (items: typeof before, at: number) => listLayoutToken(items.get(all[at]!.id)!);
  // Item 5 goes from "5." to "6.": as wide as before. Item 9 goes from "9." to "10.".
  expect(keys(after, 5)).toBe(keys(before, 5));
  expect(keys(after, 9)).not.toBe(keys(before, 9));
});

test('a prefix of the body measures only the labels of its own blocks', () => {
  const index = numbering();
  const all = paragraphs(...Array.from({ length: 6 }, () => item()));
  const { measurer, measured } = countingMeasurer();
  const items = resolveStoryListItems(all, index, undefined);
  const prefix = (count: number) => ({ blocks: all.slice(0, count), styleCascade: undefined });
  registerListGeometry(items, measurer, prefix(2));
  expect([...new Set(measured)]).toEqual(['1.@10', '2.@10']);
  measured.length = 0;
  registerListGeometry(items, measurer, prefix(4));
  expect([...new Set(measured)]).toEqual(['3.@10', '4.@10']);
  // The whole body keys every item as a pass without a prefix does.
  registerListGeometry(items, measurer);
  const fresh = resolveStoryListItems(all, index, undefined);
  registerListGeometry(fresh, measurer);
  for (const { id } of all)
    expect(listLayoutToken(items.get(id)!)).toBe(listLayoutToken(fresh.get(id)!));
});

// A w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) is one block of the body. Its cells number too.
test('an opening pass leaves the labels after its last block to the pass that shows them', () => {
  const cell = (content: string) =>
    `<w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl>`;
  const big = item('<w:sz w:val="40"/>');
  const part = load(
    `<w:document xmlns:w="${W}"><w:body>${item()}${cell(item())}${cell(big)}${big}</w:body></w:document>`,
    '/word/document.xml'
  );
  const { measurer, measured } = countingMeasurer();
  const session = createLayoutSession();
  const layout = (bodyBlockLimit?: number) =>
    layoutSemanticDocument(part, 0, {
      measurer,
      session,
      numberingIndex: numbering(),
      geometry: { width: 300, height: 400, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
      ...(bodyBlockLimit === undefined ? {} : { bodyBlockLimit }),
    });
  const labels = () => measured.filter((entry) => /^\d\./.test(entry));
  layout(2);
  expect([...new Set(labels())].sort()).toEqual(['1.@10', '2.@10']);
  layout();
  expect([...new Set(labels())].sort()).toEqual(['1.@10', '2.@10', '3.@20', '4.@20']);
});
