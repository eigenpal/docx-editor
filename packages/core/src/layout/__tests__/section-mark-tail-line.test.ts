// The empty line after a closing text-wrapping break (`w:br`, CT_Br, ECMA-376 Part 1, 17.3.3.1)
// in a paragraph that carries a section mark (`w:sectPr`, CT_SectPr, 17.6.18) holds only that
// mark. At a page bottom it may cross the bottom text margin; mid-page it keeps its height.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { ParagraphFragmentRecord, SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

// Lines are 14/1.1 pt high; 260pt of body height holds twenty of them, not twenty-one.
const lay = (body: string) =>
  layoutSemanticDocument(load(body), 1, { measurer: createFixedMeasurer(6, 14) });
const sect = (type = '') =>
  `<w:sectPr>${type ? `<w:type w:val="${type}"/>` : ''}<w:pgSz w:w="4000" w:h="5600"/>` +
  '<w:pgMar w:top="200" w:right="200" w:bottom="200" w:left="200" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>';
const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const fillers = (count: number) =>
  Array.from({ length: count }, (_, index) => paragraph(`filler ${index}`)).join('');
const closing = (sectPr: string) =>
  `<w:p><w:pPr>${sectPr}</w:pPr><w:r><w:t>closing</w:t></w:r><w:r><w:br/></w:r></w:p>`;

const pageOf = (layout: SemanticLayout, text: string): number =>
  layout.pages.findIndex((page) =>
    page.fragments.some(
      (fragment) =>
        fragment.kind === 'paragraph' &&
        fragment.lines.some((line) => line.spans.some((span) => span.text.includes(text)))
    )
  );
const topOf = (layout: SemanticLayout, text: string): number | undefined =>
  fragmentOf(layout, text)?.box.y;
const fragmentOf = (layout: SemanticLayout, text: string): ParagraphFragmentRecord | undefined =>
  layout.pages
    .flatMap((page) => page.fragments)
    .find(
      (fragment): fragment is ParagraphFragmentRecord =>
        fragment.kind === 'paragraph' &&
        fragment.lines.some((line) => line.spans.some((span) => span.text.includes(text)))
    );

describe('the empty line that holds only a section mark', () => {
  test('crosses the bottom margin instead of moving to the next page', () => {
    for (const type of ['continuous', 'nextPage']) {
      const layout = lay(fillers(19) + closing(sect(type)) + paragraph('next') + sect());
      expect(pageOf(layout, 'closing')).toBe(0);
      expect(pageOf(layout, 'next')).toBe(1);
      expect(layout.pages).toHaveLength(2);
      // The next page opens with the next section's text alone.
      expect(layout.pages[1]!.fragments).toHaveLength(1);
    }
  });

  test('keeps the ordinary fit without a section mark', () => {
    const plain = '<w:p><w:r><w:t>closing</w:t></w:r><w:r><w:br/></w:r></w:p>';
    const layout = lay(fillers(19) + plain + paragraph('next') + sect());
    // The empty line after the break opens the next page above the next paragraph.
    expect(pageOf(layout, 'next')).toBe(1);
    expect(layout.pages[1]!.fragments).toHaveLength(2);
  });

  test('keeps its height mid-page', () => {
    const marked = lay(
      fillers(5) + closing(sect('continuous')) + paragraph('next') + sect('continuous')
    );
    const plain = lay(
      fillers(5) +
        '<w:p><w:r><w:t>closing</w:t></w:r><w:r><w:br/></w:r></w:p>' +
        paragraph('next') +
        sect('continuous')
    );
    expect(topOf(marked, 'next')).toBeCloseTo(topOf(plain, 'next')!, 3);
    const closingBox = fragmentOf(marked, 'closing')!;
    expect(closingBox.lines).toHaveLength(2);
    expect(topOf(marked, 'next')).toBeCloseTo(closingBox.box.y + closingBox.box.height, 3);
  });
});

describe('the first paragraph of a continuous section on a partly filled page', () => {
  const opening = (properties: string, text = '') =>
    `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${text}</w:t><w:br/><w:t>target</w:t></w:r></w:p>`;
  const shared = (count: number, body: string) =>
    lay(fillers(count) + `<w:p><w:pPr>${sect()}</w:pPr></w:p>` + body + sect('continuous'));

  test('widow control moves the opening break with the text below it', () => {
    const moved = shared(19, opening(''));
    expect(pageOf(moved, 'target')).toBe(1);
    expect(fragmentOf(moved, 'target')!.lines).toHaveLength(2);
    expect(topOf(moved, 'target')).toBe(0);
    expect(pageOf(shared(18, opening('')), 'target')).toBe(0);
  });

  test('keepLines works independently of widow control', () => {
    const split = '<w:widowControl w:val="0"/>';
    const allowed = shared(19, opening(split, 'first'));
    expect(pageOf(allowed, 'first')).toBe(0);
    expect(pageOf(allowed, 'target')).toBe(1);
    const kept = shared(19, opening(split + '<w:keepLines/>', 'first'));
    expect(pageOf(kept, 'first')).toBe(1);
    expect(pageOf(kept, 'target')).toBe(1);
  });
});
