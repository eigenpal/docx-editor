// Two adjacent paragraphs whose outer borders match and whose `w:between` differs.
//
// ECMA-376 Part 1 compares every border: `w:between` (CT_Border, §17.3.1.5), `w:top`
// (§17.3.1.42) and `w:bottom` (§17.3.1.7) in `w:pBdr` (CT_PBdr, §17.3.1.24). §17.3.1.5 also says
// that the `w:space` of the between border is ignored. Measured output differs on both points,
// and the heights below are measured: the paragraphs share one box, the paragraph above supplies
// the rule and the space below it, and the paragraph below supplies the space above it.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { ParagraphFragmentRecord, SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const measurer = createFixedMeasurer(6, 14);

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

interface Edge {
  readonly val?: string;
  readonly sz?: number;
  readonly space?: number;
  readonly color?: string;
}
const edge = (side: string, { val = 'single', sz = 4, space = 1, color = 'auto' }: Edge) =>
  `<w:${side} w:val="${val}" w:sz="${sz}" w:space="${space}" w:color="${color}"/>`;

interface Outer {
  readonly top?: Edge;
  readonly side?: Edge | null;
  readonly bottom?: Edge;
  readonly right?: Edge;
}
/** A box in schema order. The default has no top edge, as in the measured documents. */
function pBdr(between: Edge | undefined, outer: Outer = {}): string {
  const side = outer.side === undefined ? { space: 4 } : outer.side;
  return (
    '<w:pBdr>' +
    (outer.top ? edge('top', outer.top) : '') +
    (side ? edge('left', side) : '') +
    edge('bottom', outer.bottom ?? { space: 5 }) +
    (side ? edge('right', outer.right ?? side) : '') +
    (between ? edge('between', between) : '') +
    '</w:pBdr>'
  );
}

const FILL = '<w:shd w:val="clear" w:color="auto" w:fill="FFF4CE"/>';
/** An exact 10pt line without space before or after. */
const p = (text: string, borders = '', { shd = '', before = 0, ind = '' } = {}) =>
  `<w:p><w:pPr>${borders}${shd}` +
  `<w:spacing w:before="${before}" w:after="0" w:line="200" w:lineRule="exact"/>${ind}</w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

const inCell = (content: string) =>
  `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/>` +
  `</w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${content}</w:tc>` +
  `</w:tr></w:tbl><w:p/>`;
const lanes = { body: (content: string) => content, cell: inCell };

const lay = (body: string, compatibilityMode = 15): SemanticLayout =>
  layoutSemanticDocument(load(body), 1, { measurer, compatibilityMode });

const paragraphs = (layout: SemanticLayout): ParagraphFragmentRecord[] =>
  layout.pages.flatMap((page) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind === 'paragraph'
        ? [fragment]
        : fragment.kind === 'table'
          ? fragment.rows.flatMap((row) =>
              row.cells.flatMap((cell) =>
                cell.blocks.filter(
                  (block): block is ParagraphFragmentRecord => block.kind === 'paragraph'
                )
              )
            )
          : []
    )
  );

const strokeOf = (fragment: ParagraphFragmentRecord, side: string) =>
  fragment.borders?.find((stroke) => stroke.side === side);
const topOf = (fragment: ParagraphFragmentRecord) => fragment.lines[0]!.box.y;
const bottomOf = (fragment: ParagraphFragmentRecord) =>
  fragment.lines.at(-1)!.box.y + fragment.lines.at(-1)!.box.height;

const S1: Edge = { space: 1 };
const S2: Edge = { space: 2 };
const NONE: Edge = { val: 'none', space: 1 };

/** The between edges of both paragraphs, the added height, and the space above the rule. */
const MEASURED: [string, Edge | undefined, Edge | undefined, number, number | null][] = [
  ['neither paragraph has one', undefined, undefined, 0, null],
  ['both have the same one', S1, S1, 2.5, 1],
  ['only the paragraph above has one', S1, undefined, 1.5, 0],
  ['only the paragraph below has one', undefined, S1, 1, null],
  ['the space grows from 1 to 2', S1, S2, 3.5, 2],
  ['the space shrinks from 2 to 1', S2, S1, 3.5, 1],
  ['only the paragraph above has one, with the value none', NONE, undefined, 1, null],
];

for (const [lane, wrap] of Object.entries(lanes)) {
  const pair = (above: string, below: string, options = {}, mode = 15) => {
    const [first, second] = paragraphs(lay(wrap(p('a', above) + p('b', below, options)), mode));
    return { first: first!, second: second!, added: topOf(second!) - bottomOf(first!) };
  };

  describe(`paragraphs that differ only in w:between, in the ${lane}`, () => {
    for (const [name, above, below, added, gapAbove] of MEASURED)
      test(name, () => {
        const outers: Outer[] = [{}, { side: null }, { top: { space: 5 } }];
        for (const mode of [14, 15])
          for (const outer of outers) {
            const placed = pair(pBdr(above, outer), pBdr(below, outer), {}, mode);
            expect(placed.added).toBeCloseTo(added, 6);
            // One box: nothing closes above the boundary or opens below it.
            expect(placed.first.bottomBorder).toBeUndefined();
            expect(strokeOf(placed.first, 'bottom')).toBeUndefined();
            expect(strokeOf(placed.second, 'top')).toBeUndefined();
            expect(placed.second.bottomBorder).toBeDefined();
            const rule = strokeOf(placed.second, 'between');
            if (gapAbove === null) expect(rule).toBeUndefined();
            else expect(rule!.box.y - bottomOf(placed.first)).toBeCloseTo(gapAbove, 6);
          }
      });

    test('the rule has the style of the paragraph above, and its thickness counts once', () => {
      const above: Edge = { val: 'dashed', sz: 12, space: 3, color: 'FF0000' };
      const below: Edge = { sz: 4, space: 1, color: '0000FF' };
      const { second, added } = pair(pBdr(above), pBdr(below));
      expect(added).toBeCloseTo(1 + 1.5 + 3, 6);
      const rule = strokeOf(second, 'between')!;
      expect([rule.edge.val, rule.edge.color, rule.box.height]).toEqual(['dashed', 'FF0000', 1.5]);
      expect(topOf(second) - rule.box.y - rule.box.height).toBeCloseTo(3, 6);
    });

    test('space before stays below the boundary', () => {
      expect(pair(pBdr(S1), pBdr(undefined), { before: 120 }).added).toBeCloseTo(7.5, 6);
      expect(pair(pBdr(undefined), pBdr(S1), { before: 120 }).added).toBeCloseTo(7, 6);
      expect(pair(pBdr(S1), pBdr(S2), { before: 120 }).added).toBeCloseTo(9.5, 6);
    });

    test('a different outer border still closes one box and opens another', () => {
      const color = pair(pBdr(S1), pBdr(undefined, { bottom: { space: 5, color: 'FF0000' } }));
      expect(color.added).toBeCloseTo(5.5, 6);
      expect(color.first.bottomBorder).toBeDefined();
      expect(strokeOf(color.second, 'between')).toBeUndefined();
      const right = pair(pBdr(S1), pBdr(S1, { right: { space: 6 } }));
      expect(right.added).toBeCloseTo(5.5, 6);
      expect(right.first.bottomBorder).toBeDefined();
    });

    test('a different box edge still ends the group', () => {
      const { first } = pair(pBdr(S1), pBdr(undefined), { ind: '<w:ind w:left="720"/>' });
      expect(first.bottomBorder).toBeDefined();
    });

    test('paragraphs without a drawn outer edge still compare the between edge', () => {
      const only = (between: Edge) => `<w:pBdr>${edge('between', between)}</w:pBdr>`;
      expect(pair(only(S1), only(S1)).added).toBeCloseTo(2.5, 6);
      expect(pair(only(S1), only(S2)).added).toBe(0);
    });

    test('side rules and fill run through the boundary without a gap', () => {
      for (const [, above, below] of MEASURED) {
        const [first, second] = paragraphs(
          lay(wrap(p('a', pBdr(above), { shd: FILL }) + p('b', pBdr(below), { shd: FILL })))
        );
        for (const side of ['left', 'right']) {
          const upper = strokeOf(first!, side)!.box;
          expect(upper.y + upper.height).toBeCloseTo(strokeOf(second!, side)!.box.y, 6);
        }
        const fill = first!.shadingBox!;
        expect(fill.y + fill.height).toBeCloseTo(second!.shadingBox!.y, 6);
      }
    });

    test('each boundary of a longer group reads its own two paragraphs', () => {
      const edges = [S1, undefined, S2, S2, undefined];
      const placed = paragraphs(
        lay(wrap(edges.map((between, i) => p(`p${i}`, pBdr(between))).join('')))
      ).slice(0, edges.length);
      const added = placed.slice(1).map((next, i) => topOf(next) - bottomOf(placed[i]!));
      [1.5, 2, 4.5, 2.5].forEach((height, i) => expect(added[i]).toBeCloseTo(height, 6));
      expect(placed.map((fragment) => fragment.bottomBorder !== undefined)).toEqual([
        false,
        false,
        false,
        false,
        true,
      ]);
    });
  });
}

const SMALL = {
  width: 200,
  height: 65,
  margin: { top: 10, right: 10, bottom: 10, left: 10 },
};

test('a group that breaks across pages drops the space above the rule', () => {
  const layout = layoutSemanticDocument(
    load(p('0') + p('1') + p('2') + p('a', pBdr(S1)) + p('b', pBdr(S2))),
    1,
    { measurer, geometry: SMALL, compatibilityMode: 15 }
  );
  expect(layout.pages.length).toBe(2);
  const opening = paragraphs(layout).at(-1)!;
  expect(strokeOf(opening, 'between')!.box.y).toBeCloseTo(opening.box.y, 6);
  expect(topOf(opening) - opening.box.y).toBeCloseTo(1.5, 6);
});

describe('an edit of one w:between places both neighbors again', () => {
  const variants: (Edge | undefined)[] = [
    undefined,
    S1,
    S2,
    NONE,
    { val: 'none', space: 2 },
    { space: 1, color: 'FF0000' },
  ];
  /** Two plain paragraphs, a group whose member at `index` varies, and a plain tail. */
  const body = (index: number, between: Edge | undefined, others: Edge | undefined) =>
    p('x') +
    p('y') +
    [0, 1, 2].map((i) => p(`g${i}`, pBdr(i === index ? between : others), { shd: FILL })).join('') +
    Array.from({ length: 6 }, (_, i) => p(`t${i}`)).join('');

  for (const index of [0, 1, 2])
    for (const others of [undefined, S1, NONE])
      test(`member ${index}, others ${others ? (others.val ?? 'single') : 'omitted'}`, () => {
        const options = {
          measurer,
          geometry: SMALL,
          compatibilityMode: 15,
          session: createLayoutSession(),
          cache: createParagraphLayoutCache(),
        };
        let revision = 0;
        for (const from of variants)
          for (const to of variants) {
            if (from === to) continue;
            layoutSemanticDocument(load(body(index, from, others)), ++revision, options);
            const part = load(body(index, to, others));
            const warm = layoutSemanticDocument(part, ++revision, options);
            const cold = layoutSemanticDocument(part, revision, {
              measurer,
              geometry: SMALL,
              compatibilityMode: 15,
            });
            expect(warm.pages.map((page) => page.fragments)).toEqual(
              cold.pages.map((page) => page.fragments)
            );
          }
      });
});
