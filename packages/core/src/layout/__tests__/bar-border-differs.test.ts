// Two adjacent paragraphs whose outer borders match and whose `w:bar` differs.
//
// ECMA-376 Part 1 §17.3.1.5 compares every border in `w:pBdr` (CT_PBdr, §17.3.1.24), which
// includes `w:bar` (CT_Border, §17.3.1.4). Measured output differs: a different bar does not end
// the group, and the heights below are measured. Each paragraph still draws its own bar.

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

const edge = (side: string, space: number, { val = 'single', sz = 4, color = 'auto' } = {}) =>
  `<w:${side} w:val="${val}" w:sz="${sz}" w:space="${space}" w:color="${color}"/>`;
const BETWEEN = edge('between', 1);
const THIN = edge('bar', 0);
const THICK = edge('bar', 2, { sz: 8, color: 'FF0000' });
const NONE = edge('bar', 0, { val: 'none' });

const LEFT = edge('left', 4);
const BOTTOM = edge('bottom', 5);
const RIGHT = edge('right', 4);
const BOX = LEFT + BOTTOM + RIGHT;
/** `outer` holds the drawn outer edges and `inner` the between and bar edges, in schema order. */
const pBdr = (inner: string, outer = BOX) => `<w:pBdr>${outer}${inner}</w:pBdr>`;

const FILL = '<w:shd w:val="clear" w:color="auto" w:fill="EEF1F4"/>';
/** An exact 10pt line without space after. */
const p = (text: string, borders = '', { shd = '', before = 0, ind = '' } = {}) =>
  `<w:p><w:pPr>${borders}${shd}` +
  `<w:spacing w:before="${before}" w:after="0" w:line="200" w:lineRule="exact"/>${ind}</w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

const inCell = (content: string) =>
  `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="6000"/>` +
  `</w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>${content}</w:tc>` +
  `</w:tr></w:tbl><w:p/>`;
const lanes = { body: (content: string) => content, cell: inCell };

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

/** The bar of the paragraph above and of the paragraph below. */
const BARS: [string, string, string][] = [
  ['neither paragraph has one', '', ''],
  ['only the paragraph above has one', THIN, ''],
  ['only the paragraph below has one', '', THIN],
  ['both have the same one', THIN, THIN],
  ['the bars differ', THIN, THICK],
  ['only the paragraph above has one, with the value none', NONE, ''],
];

for (const [lane, wrap] of Object.entries(lanes)) {
  const pair = (above: string, below: string, options = {}, mode = 15) => {
    const [first, second] = paragraphs(
      layoutSemanticDocument(load(wrap(p('a', above) + p('b', below, options))), 1, {
        measurer,
        compatibilityMode: mode,
      })
    );
    return { first: first!, second: second!, added: topOf(second!) - bottomOf(first!) };
  };

  describe(`paragraphs that differ in w:bar, in the ${lane}`, () => {
    for (const [name, above, below] of BARS)
      test(name, () => {
        for (const mode of [14, 15])
          for (const outer of [BOX, BOTTOM, edge('top', 5) + BOX])
            for (const before of [0, 240]) {
              // The `w:between` of the paragraph above adds its 0.5pt rule and 1pt space.
              const placed = pair(
                pBdr(BETWEEN + above, outer),
                pBdr(below, outer),
                { before },
                mode
              );
              expect(placed.added).toBeCloseTo(1.5 + before / 20, 6);
              expect(placed.first.bottomBorder).toBeUndefined();
              expect(strokeOf(placed.second, 'top')).toBeUndefined();
              expect(strokeOf(placed.second, 'between')).toBeDefined();
              expect(placed.second.bottomBorder).toBeDefined();
            }
      });

    test('each paragraph draws its own bar beside its own lines', () => {
      const { first, second } = pair(pBdr(BETWEEN + THIN), pBdr(BETWEEN + THICK));
      const [thin, thick] = [strokeOf(first, 'bar')!, strokeOf(second, 'bar')!];
      expect([thin.edge.color, thin.box.width]).toEqual([null, 0.5]);
      expect([thick.edge.color, thick.box.width]).toEqual(['FF0000', 1]);
      for (const [fragment, bar] of [
        [first, thin],
        [second, thick],
      ] as const) {
        expect(bar.box.y).toBeCloseTo(topOf(fragment), 6);
        expect(bar.box.y + bar.box.height).toBeCloseTo(bottomOf(fragment), 6);
      }
      const alone = pair(pBdr(BETWEEN + THIN), pBdr(BETWEEN));
      expect(strokeOf(alone.first, 'bar')).toBeDefined();
      expect(strokeOf(alone.second, 'bar')).toBeUndefined();
    });

    test('an equal fill and the side rules run through the boundary', () => {
      const [upper, lower] = paragraphs(
        layoutSemanticDocument(
          load(wrap(p('a', pBdr(BETWEEN + THIN), { shd: FILL }) + p('b', pBdr(''), { shd: FILL }))),
          1,
          { measurer, compatibilityMode: 15 }
        )
      );
      const fill = upper!.shadingBox!;
      expect(fill.y + fill.height).toBeCloseTo(lower!.shadingBox!.y, 6);
      for (const side of ['left', 'right']) {
        const rule = strokeOf(upper!, side)!.box;
        expect(rule.y + rule.height).toBeCloseTo(strokeOf(lower!, side)!.box.y, 6);
      }
    });

    test('a different outer border or box edge still ends the group', () => {
      const above = pBdr(BETWEEN + THIN);
      const others: [string, object][] = [
        [pBdr('', LEFT + edge('bottom', 5, { color: 'FF0000' }) + RIGHT), {}],
        [pBdr('', LEFT + BOTTOM + edge('right', 6)), {}],
        [pBdr('', LEFT + BOTTOM), {}],
        [pBdr(''), { ind: '<w:ind w:left="720"/>' }],
      ];
      for (const [below, options] of others) {
        const { first, second, added } = pair(above, below, options);
        expect(added).toBeCloseTo(5.5, 6);
        expect(first.bottomBorder).toBeDefined();
        expect(strokeOf(second, 'between')).toBeUndefined();
      }
    });

    test('paragraphs without a drawn outer edge still compare the bar', () => {
      expect(pair(pBdr(BETWEEN + THIN, ''), pBdr(BETWEEN + THIN, '')).added).toBeCloseTo(2.5, 6);
      expect(pair(pBdr(BETWEEN + THIN, ''), pBdr(BETWEEN, '')).added).toBe(0);
    });
  });

  test(`an edit of one w:bar matches a new layout, in the ${lane}`, () => {
    const geometry = {
      width: 400,
      height: 85,
      margin: { top: 10, right: 10, bottom: 10, left: 10 },
    };
    const bars = ['', THIN, THICK, NONE];
    const body = (index: number, bar: string, others: string) =>
      p('x') +
      wrap(
        [0, 1, 2]
          .map((i) => p(`g${i}`, pBdr(BETWEEN + (i === index ? bar : others)), { shd: FILL }))
          .join('')
      ) +
      [0, 1, 2, 3].map((i) => p(`t${i}`)).join('');
    for (const index of [0, 1, 2])
      for (const others of ['', THIN]) {
        const base = { measurer, geometry, compatibilityMode: 15 };
        const warm = {
          ...base,
          session: createLayoutSession(),
          cache: createParagraphLayoutCache(),
        };
        let revision = 0;
        for (const from of bars)
          for (const to of bars) {
            if (from === to) continue;
            layoutSemanticDocument(load(body(index, from, others)), ++revision, warm);
            const part = load(body(index, to, others));
            const reused = layoutSemanticDocument(part, ++revision, warm);
            const fresh = layoutSemanticDocument(part, revision, base);
            expect(reused.pages.map((page) => page.fragments)).toEqual(
              fresh.pages.map((page) => page.fragments)
            );
          }
      }
  });
}
