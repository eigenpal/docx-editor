// Shaded paragraph groups: `w:pBdr` (ECMA-376 §17.3.1.24, `CT_PBdr`) and `w:shd` (§17.3.1.31,
// `CT_Shd`).
//
// A boxed callout is a title paragraph and step paragraphs that share one border set and one
// fill. The steps hang their numbers (`w:left` 473, `w:hanging` 360) under a flush title
// (`w:left` 113), so both boxes start at the same edge and the paragraphs are ONE group: no
// rule between the title and the first step, and one fill without white bands through the
// space after each step.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { buildStyleCascadeTable, type StyleCascadeTable } from '../style-cascade.ts';
import type { ParagraphFragmentRecord, SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const edge = (side: string, sz: number, space: number) =>
  `<w:${side} w:val="single" w:sz="${sz}" w:space="${space}" w:color="808000"/>`;
const BOX = `<w:pBdr>${['top', 'left', 'bottom', 'right'].map((s) => edge(s, 6, 4)).join('')}</w:pBdr>`;
const FILL = '<w:shd w:val="clear" w:color="auto" w:fill="FFF4CE"/>';

const STYLES =
  `<w:styles xmlns:w="${W}">` +
  `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>` +
  `<w:pPr><w:spacing w:after="160"/></w:pPr></w:style>` +
  `<w:style w:type="paragraph" w:styleId="Box"><w:name w:val="Box"/><w:basedOn w:val="Normal"/>` +
  `<w:pPr>${BOX}${FILL}<w:spacing w:after="0"/><w:ind w:left="113" w:right="113"/></w:pPr></w:style>` +
  `<w:style w:type="paragraph" w:styleId="Step"><w:name w:val="Step"/><w:basedOn w:val="Box"/>` +
  `<w:pPr><w:spacing w:after="40"/><w:ind w:left="473" w:right="113" w:hanging="360"/></w:pPr></w:style>` +
  `<w:style w:type="paragraph" w:styleId="Bar"><w:name w:val="Bar"/><w:basedOn w:val="Normal"/>` +
  `<w:pPr><w:pBdr>${edge('left', 24, 6)}</w:pBdr>${FILL}<w:spacing w:after="200"/>` +
  `<w:ind w:left="170"/></w:pPr></w:style>` +
  `</w:styles>`;

function styles(): StyleCascadeTable {
  const parsed = readOoxmlPart(STYLES, { name: '/word/styles.xml', contentType: 'app/xml' });
  if (!parsed.ok) throw new Error(parsed.reason);
  return buildStyleCascadeTable(parsed.part.root);
}

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const measurer = createFixedMeasurer(6, 14);
const lay = (body: string): SemanticLayout =>
  layoutSemanticDocument(load(body), 1, { measurer, styleCascade: styles() });

const p = (style: string, text: string, pPr = '') =>
  `<w:p><w:pPr><w:pStyle w:val="${style}"/>${pPr}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const plain = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const callout =
  p('Box', 'Title') + p('Step', '1. One') + p('Step', '2. Two') + p('Step', '3. Three');

function bodyParagraphs(layout: SemanticLayout): ParagraphFragmentRecord[] {
  return layout.pages.flatMap((page) =>
    page.fragments.filter((f): f is ParagraphFragmentRecord => f.kind === 'paragraph')
  );
}

function cellParagraphs(layout: SemanticLayout): ParagraphFragmentRecord[] {
  const found: ParagraphFragmentRecord[] = [];
  for (const fragment of layout.pages[0]!.fragments) {
    if (fragment.kind !== 'table') continue;
    for (const row of fragment.rows) {
      for (const cell of row.cells) {
        for (const block of cell.blocks) if (block.kind === 'paragraph') found.push(block);
      }
    }
  }
  return found;
}

const sides = (fragment: ParagraphFragmentRecord) =>
  (fragment.borders ?? []).map((stroke) => stroke.side);

/** Each fill ends where the next one starts. */
function expectContinuousFill(fragments: readonly ParagraphFragmentRecord[]): void {
  for (let index = 0; index + 1 < fragments.length; index += 1) {
    const upper = fragments[index]!.shadingBox!;
    const lower = fragments[index + 1]!.shadingBox!;
    expect(upper.y + upper.height).toBeCloseTo(lower.y, 6);
    expect(upper.x).toBeCloseTo(lower.x, 6);
    expect(upper.width).toBeCloseTo(lower.width, 6);
  }
}

describe('a hanging step groups with a flush title that has the same box edge', () => {
  test('the box opens above the title and closes below the last step only', () => {
    const [title, one, two, three] = bodyParagraphs(lay(callout));
    expect(sides(title!)).toEqual(['top', 'left', 'right']);
    expect(sides(one!)).toEqual(['left', 'right']);
    expect(sides(two!)).toEqual(['left', 'right']);
    expect(sides(three!)).toEqual(['bottom', 'left', 'right']);
    expect(title!.bottomBorder).toBeUndefined();
  });

  test('the fill runs through the space after each step', () => {
    const fragments = bodyParagraphs(lay(callout));
    const two = fragments[2]!;
    // The 2pt space after a step is inside the group, so its fill covers it.
    expect(two.shadingBox!.y + two.shadingBox!.height).toBeCloseTo(two.box.y + two.box.height, 6);
    expectContinuousFill(fragments.slice(0, 4));
  });

  test('the same callout groups and fills the same way in a table cell', () => {
    const layout = lay(`<w:tbl><w:tr><w:tc>${callout}</w:tc></w:tr></w:tbl>`);
    const [title, one, , three] = cellParagraphs(layout);
    expect(sides(title!)).toEqual(['top', 'left', 'right']);
    expect(sides(one!)).toEqual(['left', 'right']);
    expect(sides(three!)).toContain('bottom');
    expectContinuousFill(cellParagraphs(layout));
  });

  test('a step whose box starts at another edge opens its own box', () => {
    const shifted = '<w:ind w:left="600" w:right="113" w:hanging="360"/>';
    const [title, one] = bodyParagraphs(lay(p('Box', 'Title') + p('Step', '1. One', shifted)));
    expect(sides(title!)).toContain('bottom');
    expect(sides(one!)).toContain('top');
    // Each box keeps its own fill, from its top rule to its bottom rule.
    const bottom = title!.borders!.find((stroke) => stroke.side === 'bottom')!.box;
    expect(title!.shadingBox!.y + title!.shadingBox!.height).toBeCloseTo(
      bottom.y + bottom.height,
      6
    );
  });
});

describe('shading without a box', () => {
  const shaded = (text: string, fill = 'FFF4CE') =>
    p('Normal', text, `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>`);

  test('one fill runs through the spacing between paragraphs with the same shading', () => {
    const fragments = bodyParagraphs(lay(plain('a') + shaded('b') + shaded('c') + plain('d')));
    expectContinuousFill(fragments.slice(1, 3));
    const last = fragments[2]!;
    // The last paragraph's space after stays unfilled, and so does the first one's before.
    expect(last.shadingBox!.y + last.shadingBox!.height).toBeCloseTo(
      last.lines.at(-1)!.box.y + last.lines.at(-1)!.box.height,
      6
    );
    expect(fragments[1]!.shadingBox!.y).toBe(fragments[1]!.lines[0]!.box.y);
  });

  test('a different fill keeps its own band', () => {
    const [first, second] = bodyParagraphs(lay(shaded('b') + shaded('c', 'E2EFD9')));
    expect(first!.shadingBox!.y + first!.shadingBox!.height).toBeLessThan(second!.shadingBox!.y);
  });
});

describe('a left bar beside a fill', () => {
  test('the fill starts 1.4pt before the text, clear of the bar and its space', () => {
    const [first, second] = bodyParagraphs(lay(p('Bar', 'a') + p('Bar', 'b')));
    const bar = first!.borders!.find((stroke) => stroke.side === 'left')!;
    const textLeft = first!.box.x;
    expect(first!.shadingBox!.x).toBeCloseTo(textLeft - 1.4, 6);
    expect(bar.box.x + bar.box.width).toBeLessThan(first!.shadingBox!.x);
    expectContinuousFill([first!, second!]);
  });

  test('a right rule takes the fill out to the rule', () => {
    const right = `<w:pBdr>${edge('right', 24, 6)}</w:pBdr>`;
    const [fragment] = bodyParagraphs(lay(p('Bar', 'a', right)));
    const rule = fragment!.borders!.find((stroke) => stroke.side === 'right')!;
    const fill = fragment!.shadingBox!;
    expect(fill.x + fill.width).toBeCloseTo(rule.box.x + rule.box.width, 6);
  });
});

describe('incremental layout', () => {
  test('a neighbour that takes the same fill extends the fill above it', () => {
    const options = {
      measurer,
      styleCascade: styles(),
      session: createLayoutSession(),
      cache: createParagraphLayoutCache(),
    };
    const fill = (color: string) => `<w:shd w:val="clear" w:color="auto" w:fill="${color}"/>`;
    const doc = (color: string) =>
      plain('head') + p('Normal', 'a', fill('FFF4CE')) + p('Normal', 'b', fill(color));
    layoutSemanticDocument(load(doc('E2EFD9')), 1, options);
    const warm = layoutSemanticDocument(load(doc('FFF4CE')), 2, options);
    const cold = lay(doc('FFF4CE'));
    expect(bodyParagraphs(warm).map((f) => f.shadingBox)).toEqual(
      bodyParagraphs(cold).map((f) => f.shadingBox)
    );
  });
});

describe('a fill group across a page boundary', () => {
  const geometry = {
    width: 200,
    height: 100,
    margin: { top: 10, right: 10, bottom: 10, left: 10 },
  };
  const shaded = (text: string) =>
    p(
      'Normal',
      text,
      '<w:shd w:val="clear" w:color="auto" w:fill="FFF4CE"/><w:spacing w:after="300"/>'
    );

  test('the fill stops at the bottom of the page flow area', () => {
    // 14pt lines and 15pt after: the third paragraph ends at 72pt of an 80pt flow area, and
    // its space after reaches past the bottom.
    const body = Array.from({ length: 8 }, (_, index) => shaded(`line ${index}`)).join('');
    const layout = layoutSemanticDocument(load(body), 1, { measurer, geometry });
    expect(layout.pages.length).toBeGreaterThan(1);
    const contentHeight = geometry.height - geometry.margin.top - geometry.margin.bottom;
    for (const page of layout.pages) {
      for (const fragment of page.fragments) {
        if (fragment.kind !== 'paragraph' || !fragment.shadingBox) continue;
        const box = fragment.shadingBox;
        expect(box.y + box.height).toBeLessThanOrEqual(contentHeight + 1e-6);
      }
    }
  });

  test('a paragraph split across pages fills each part to its own lines', () => {
    const long = 'word '.repeat(60);
    const body = shaded('above') + shaded(long);
    const layout = layoutSemanticDocument(load(body), 1, {
      measurer,
      styleCascade: styles(),
      geometry,
    });
    const parts = bodyParagraphs(layout).filter(
      (fragment) => fragment.paragraphId === bodyParagraphs(layout)[1]!.paragraphId
    );
    expect(parts.length).toBeGreaterThan(1);
    const [first, ...rest] = parts;
    // The first part continues the fill from the paragraph above, through its space before.
    expect(first!.shadingBox!.y).toBeCloseTo(first!.box.y, 6);
    for (const part of [first!, ...rest.slice(0, -1)]) {
      const lastLine = part.lines.at(-1)!.box;
      expect(part.shadingBox!.y + part.shadingBox!.height).toBeCloseTo(
        lastLine.y + lastLine.height,
        6
      );
    }
    // A continuation part starts at its own first line.
    expect(rest[0]!.shadingBox!.y).toBeCloseTo(rest[0]!.lines[0]!.box.y, 6);
  });
});
