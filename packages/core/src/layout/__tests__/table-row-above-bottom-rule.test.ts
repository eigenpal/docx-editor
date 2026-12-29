// The band between two rows with collapsed borders. The `w:bottom` (CT_Border, ECMA-376 Part 1
// §17.4.3) of the row above can be wider than the top rule of the row below: its cell `w:top`
// (§17.4.74) or the table's `w:insideH` (§17.4.22). Only the row's own top rule adds to its top
// cell margin (`w:tblCellMar`, CT_TblCellMar, §17.4.42). The rest of the wider rule uses that
// margin. The bottom rule comes from the cell (`w:tcBorders`, CT_TcBorders, §17.4.66) or from
// the first row of the table style (`w:tblStylePr`, CT_TblStylePr, §17.7.6.6).

import { describe, expect, test } from 'bun:test';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import { paragraphFragmentsOf, type SemanticLayout } from '../semantic-records.ts';
import { buildStyleCascadeTable } from '../style-cascade.ts';
import { reuseTableRowsFromForTests, withoutTableRowReuse } from '../table-structure-rows.ts';
import { cell, lay, load, read, W } from './table-row-keep-fixtures.ts';

/** Rule widths are in points; `w:sz` counts eighths. */
const rule = (side: string, pt: number) =>
  `<w:${side} w:val="single" w:sz="${pt * 8}" w:space="0" w:color="auto"/>`;
const tcBorders = (inner: string) => `<w:tcBorders>${inner}</w:tcBorders>`;
const BOTTOM = tcBorders(rule('bottom', 1.5));
/** One exact 11.5pt line. */
const line = (text: string) =>
  '<w:p><w:pPr><w:widowControl w:val="0"/><w:spacing w:before="0" w:after="0" w:line="230" ' +
  `w:lineRule="exact"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const row = (name: string, tcPr = '', front = '', firstTcPr = tcPr) =>
  `<w:tr>${front}${cell(line(`${name}a`), firstTcPr)}${cell(line(`${name}b`), tcPr)}</w:tr>`;

interface Options {
  readonly insideH?: number;
  readonly borders?: string;
  /** Top and bottom cell margins in twips: 2.85pt and 4.25pt. */
  readonly margins?: readonly [number, number];
  readonly fixed?: boolean;
  readonly style?: string;
}
const table = (rows: readonly string[], options: Options = {}) => {
  const [top, bottom] = options.margins ?? [57, 85];
  const inside = options.insideH ? rule('insideH', options.insideH) : '';
  return (
    `<w:tbl><w:tblPr>${options.style ? `<w:tblStyle w:val="${options.style}"/>` : ''}` +
    `<w:tblW w:w="6000" w:type="dxa"/><w:tblBorders>${options.borders ?? ''}${inside}</w:tblBorders>` +
    `<w:tblLayout w:type="${options.fixed === false ? 'autofit' : 'fixed'}"/>` +
    `<w:tblCellMar><w:top w:w="${top}" w:type="dxa"/><w:bottom w:w="${bottom}" w:type="dxa"/></w:tblCellMar>` +
    '<w:tblLook w:firstRow="1"/></w:tblPr>' +
    `<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>${rows.join('')}</w:tbl>`
  );
};

/** The top of the first line of each row, in the last column, by page. */
const lineTops = (layout: SemanticLayout): number[][] =>
  layout.pages.map((page) =>
    page.fragments.flatMap((fragment) =>
      fragment.kind === 'table'
        ? fragment.rows.flatMap((item) => {
            const block = item.cells.at(-1)!.blocks[0];
            return block?.kind === 'paragraph' ? [block.lines[0]!.box.y] : [];
          })
        : []
    )
  );
const pitches = (layout: SemanticLayout) => {
  const tops = lineTops(layout)[0]!;
  return tops.slice(1).map((top, index) => Math.round((top - tops[index]!) * 100) / 100);
};

describe('a bottom rule wider than the top rule of the next row', () => {
  for (const mode of [14, 15])
    for (const fixed of [true, false])
      test(`uses the top margin of the next row (mode ${mode}, ${fixed ? 'fixed' : 'AutoFit'})`, () => {
        const pitch = (upper: string, options: Options, lower = '') =>
          pitches(
            lay(load(table([row('A', upper), row('B', lower)], { fixed, ...options })), mode)
          );
        // 11.5pt line + 2.85pt top margin + 4.25pt bottom margin = 18.6pt.
        expect(pitch(BOTTOM, {})).toEqual([18.6]);
        expect(pitch('', { insideH: 0.25 })).toEqual([18.85]);
        expect(pitch(BOTTOM, { insideH: 0.25 })).toEqual([18.85]);
        expect(pitch(BOTTOM, { insideH: 1 })).toEqual([19.6]);
        expect(pitch(BOTTOM, { insideH: 2 })).toEqual([20.6]);
        // The 0.15pt of a 3pt rule outside the margin is less than the 0.25pt own rule.
        expect(pitch(tcBorders(rule('bottom', 3)), { insideH: 0.25 })).toEqual([18.85]);
        // A 6pt rule passes the margin by 3.15pt.
        expect(pitch(tcBorders(rule('bottom', 6)), { insideH: 0.25 })).toEqual([21.75]);
        // An equal or wider top rule of the lower row adds its full width.
        expect(pitch(BOTTOM, { insideH: 0.25 }, tcBorders(rule('top', 1.5)))).toEqual([20.1]);
        // Without margins the whole rule adds to the pitch.
        expect(pitch(BOTTOM, { insideH: 0.25, margins: [0, 0] })).toEqual([13]);
      });

  test('the first row of a table style gives the same pitch and stroke as a cell border', () => {
    const styleCascade = buildStyleCascadeTable(
      read(
        `<w:styles xmlns:w="${W}"><w:style w:type="table" w:styleId="Head">` +
          `<w:tblStylePr w:type="firstRow"><w:tcPr>${BOTTOM}</w:tcPr></w:tblStylePr>` +
          '</w:style></w:styles>',
        '/word/styles.xml'
      ).root
    );
    const rows = (upper: string) => [row('A', upper), row('B'), row('C')];
    const styled = lay(load(table(rows(''), { insideH: 0.25, style: 'Head' })), 15, {
      styleCascade,
    });
    const direct = lay(load(table(rows(BOTTOM), { insideH: 0.25 })));
    for (const layout of [styled, direct]) {
      expect(pitches(layout)).toEqual([18.85, 18.85]);
      const fragment = layout.pages[0]!.fragments[0]!;
      if (fragment.kind !== 'table') throw new Error('Expected a table');
      // The wider rule still paints at its full width.
      for (const item of fragment.rows[0]!.cells) {
        const strokes = item.borders?.strokes?.filter((stroke) => stroke.side === 'bottom') ?? [];
        expect(strokes.map((stroke) => stroke.height)).toEqual([1.5]);
      }
    }
  });

  test('the widest top rule in the lower row sets the space for every cell', () => {
    const lower = row('B', '', '', tcBorders(rule('top', 1)));
    const layout = lay(load(table([row('A', BOTTOM), lower], { insideH: 0.25 })));
    expect(pitches(layout)).toEqual([19.6]);
  });

  test('a merged cell or a row border exception at the boundary keeps the whole band', () => {
    const options = { insideH: 0.25 };
    const merged = (name: string, vMerge: string, tcPr = '', front = '') =>
      row(name, tcPr, front, `${vMerge}${tcPr}`);
    const minimum = '<w:trPr><w:trHeight w:val="240" w:hRule="atLeast"/></w:trPr>';
    const continued = (front: string) =>
      pitches(
        lay(
          load(
            table(
              [
                merged('A', '<w:vMerge w:val="restart"/>', BOTTOM),
                merged('B', '<w:vMerge/>', '', front),
                row('C'),
              ],
              options
            )
          )
        )
      );
    expect(continued('')).toEqual([20.1, 18.85]);
    // The 12pt minimum reserves the same band as the content: 12 + 2.85 + 4.25 + 1.5.
    const [, belowMinimum] = continued(minimum);
    expect(belowMinimum).toBeCloseTo(19.35, 5);
    const exception = `<w:tblPrEx><w:tblBorders>${rule('insideH', 0.25)}</w:tblBorders></w:tblPrEx>`;
    const excepted = lay(load(table([row('A', BOTTOM), row('B', '', exception)], options)));
    expect(pitches(excepted)).toEqual([20.1]);
  });

  test('an exact row that opens a page has the same height below either rule', () => {
    const exact = '<w:trPr><w:trHeight w:val="900" w:hRule="exact"/></w:trPr>';
    const opened = (upper: string) => {
      const rows = ['A', 'B', 'C', 'D', 'E'].map((name) => row(name, upper, exact));
      const layout = lay(load(table(rows, { insideH: 0.25, borders: rule('top', 1) })));
      const fragment = layout.pages[1]!.fragments[0]!;
      if (fragment.kind !== 'table') throw new Error('Expected a table');
      return fragment.rows[0]!.box.height;
    };
    expect(opened(BOTTOM)).toBeCloseTo(opened(''), 5);
  });

  test('typing and splitting paragraphs keep incremental layout equal to a full layout', () => {
    const restore = reuseTableRowsFromForTests(1);
    try {
      const names = Array.from({ length: 14 }, (_, index) => `R${index}`);
      const rows = names.map((name, index) => row(name, index % 3 === 0 ? BOTTOM : ''));
      let part = load(table(rows, { insideH: 0.25 }));
      const session = createLayoutSession();
      const cache = createParagraphLayoutCache();
      const first = lay(part, 15, { session, cache });
      expect(first.pages.length).toBeGreaterThan(1);
      const ids = first.pages.flatMap((page) =>
        [...paragraphFragmentsOf(page)].map((entry) => entry.paragraphId)
      );
      const same = () => {
        const incremental = lay(part, 15, { session, cache });
        const full = withoutTableRowReuse(() => lay(part));
        expect(JSON.stringify(incremental.pages)).toBe(JSON.stringify(full.pages));
      };
      // The row with the wide rule, the row below it, and the same pair at the page break.
      for (const index of [6, 8, 12, 14, 18, 20]) {
        const edit = applyTreeOp(part, {
          op: 'insertText',
          paragraphId: ids[index]!,
          offset: 0,
          text: 'x',
        });
        if (!edit.ok) throw new Error(edit.reason);
        part = edit.part;
        same();
        const split = applyTreeOp(part, {
          op: 'splitParagraph',
          paragraphId: ids[index]!,
          offset: 1,
        });
        if (!split.ok) throw new Error(split.reason);
        part = split.part;
        same();
      }
    } finally {
      restore();
    }
  });
});
