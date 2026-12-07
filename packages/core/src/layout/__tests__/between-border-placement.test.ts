// Where the `w:between` rule of a paragraph border group sits (ECMA-376 Part 1, §17.3.1.5,
// `CT_Border` in `CT_PBdr`, §17.3.1.24).
//
// The rule is "always located at the bottom of each paragraph with an identical following
// paragraph, taking into account any space after". So it sits below the space after, its
// `w:space` lies above it, and the same space again separates it from the next paragraph's
// text. The next paragraph's space before goes below the rule. The rule belongs to the
// paragraph below it: when the group breaks across pages, it opens the next page.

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

const measurer = createFixedMeasurer(6, 14);
const lay = (body: string): SemanticLayout => layoutSemanticDocument(load(body), 1, { measurer });

/** 0.75pt rules; `space` in points. */
const edge = (side: string, space: number) =>
  `<w:${side} w:val="single" w:sz="6" w:space="${space}" w:color="808080"/>`;
const pBdr = (between: number) =>
  `<w:pBdr>${edge('top', 4)}${edge('left', 4)}${edge('bottom', 4)}${edge('right', 4)}` +
  `${edge('between', between)}</w:pBdr>`;

/** `after` and `before` in twips. */
const grouped = (text: string, { between = 4, after = 120, before = 0 } = {}) =>
  `<w:p><w:pPr>${pBdr(between)}<w:shd w:val="clear" w:color="auto" w:fill="FFF4CE"/>` +
  `<w:spacing w:before="${before}" w:after="${after}"/></w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

function paragraphs(layout: SemanticLayout): ParagraphFragmentRecord[] {
  const found: ParagraphFragmentRecord[] = [];
  for (const fragment of layout.pages[0]!.fragments) {
    if (fragment.kind === 'paragraph') found.push(fragment);
    if (fragment.kind !== 'table') continue;
    for (const row of fragment.rows)
      for (const cell of row.cells)
        for (const block of cell.blocks) if (block.kind === 'paragraph') found.push(block);
  }
  return found;
}

const rule = (fragment: ParagraphFragmentRecord) =>
  fragment.borders?.find((stroke) => stroke.side === 'between')?.box;
const linesBottom = (fragment: ParagraphFragmentRecord) => {
  const last = fragment.lines.at(-1)!.box;
  return last.y + last.height;
};

function expectBetweenPlacement(
  [upper, lower]: ParagraphFragmentRecord[],
  { space, after, before }: { space: number; after: number; before: number }
): void {
  expect(rule(upper!)).toBeUndefined();
  const between = rule(lower!)!;
  expect(between.y).toBeCloseTo(linesBottom(upper!) + after + space, 6);
  expect(lower!.lines[0]!.box.y).toBeCloseTo(between.y + between.height + space + before, 6);
  // The fill and the side rules run through the rule and both spaces.
  expect(upper!.shadingBox!.y + upper!.shadingBox!.height).toBeCloseTo(lower!.shadingBox!.y, 6);
}

describe('the between rule sits below the space after', () => {
  test('with its space above and below it', () => {
    expectBetweenPlacement(paragraphs(lay(grouped('a') + grouped('b'))), {
      space: 4,
      after: 6,
      before: 0,
    });
  });

  test('with no space, directly under the space after', () => {
    const options = { between: 0 };
    expectBetweenPlacement(paragraphs(lay(grouped('a', options) + grouped('b', options))), {
      space: 0,
      after: 6,
      before: 0,
    });
  });

  test('with the next paragraph space before below it', () => {
    const options = { after: 0, before: 240 };
    expectBetweenPlacement(paragraphs(lay(grouped('a', options) + grouped('b', options))), {
      space: 4,
      after: 0,
      before: 12,
    });
  });

  test('with a space before that collapses into the space after', () => {
    // Equal before and after: the space before adds nothing below the rule.
    const options = { after: 120, before: 120 };
    expectBetweenPlacement(paragraphs(lay(grouped('a', options) + grouped('b', options))), {
      space: 4,
      after: 6,
      before: 0,
    });
  });

  test('the same in a table cell', () => {
    const cell = `<w:tbl><w:tr><w:tc>${grouped('a') + grouped('b')}</w:tc></w:tr></w:tbl>`;
    expectBetweenPlacement(paragraphs(lay(cell)), { space: 4, after: 6, before: 0 });
  });

  test('the bottom rule of the last paragraph stays under its text', () => {
    const [, last] = paragraphs(lay(grouped('a') + grouped('b')));
    const bottom = last!.bottomBorder!.box;
    expect(bottom.y).toBeCloseTo(linesBottom(last!) + 4, 6);
  });
});

describe('a group that breaks across pages', () => {
  test('the between rule opens the next page with its paragraph', () => {
    const geometry = {
      width: 200,
      height: 100,
      margin: { top: 10, right: 10, bottom: 10, left: 10 },
    };
    // 14pt lines and 30pt after: the space after the third paragraph runs past the 80pt flow
    // area, and the fourth paragraph starts the next page.
    const options = { after: 600 };
    const body = Array.from({ length: 4 }, (_, index) => grouped(`p${index}`, options)).join('');
    const layout = layoutSemanticDocument(load(body), 1, { measurer, geometry });
    expect(layout.pages.length).toBeGreaterThan(1);
    for (const page of layout.pages)
      for (const fragment of page.fragments) {
        if (fragment.kind !== 'paragraph') continue;
        for (const stroke of fragment.borders ?? [])
          expect(stroke.box.y + stroke.box.height).toBeLessThanOrEqual(80 + 1e-6);
      }
    const first = layout.pages[1]!.fragments.find(
      (fragment): fragment is ParagraphFragmentRecord => fragment.kind === 'paragraph'
    )!;
    const opening = rule(first)!;
    expect(opening.y).toBe(0);
    expect(first.lines[0]!.box.y).toBeCloseTo(opening.height + 4, 6);
  });
});
