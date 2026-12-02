// Geometry of an `m:m` (ECMA-376 Part 1, 22.1.2.60): cells aligned in rows and columns.

import {
  equationMatrixColumnJustification,
  type EquationExpression,
  type EquationMatrixSpacing,
} from '@docx-editor.dev/core/store';
import type { EquationGeometry, EquationGeometryBase } from './equation-layout.ts';
import { equationInk } from './equation-ink.ts';
import { box, shifted } from './equation-scripts.ts';
import type { TextMeasurer } from './semantic-records.ts';

type MatrixExpression = Extract<EquationExpression, { readonly kind: 'matrix' }>;

/** The geometry of an `m:m`. */
export interface EquationMatrixGeometry extends EquationGeometryBase {
  /** A matrix: cells in rows and columns. */
  readonly kind: 'matrix';
  /**
   * The cells, row by row, at their places in the matrix. An empty cell is an empty row that
   * keeps the width of a placeholder and draws nothing.
   */
  readonly rows: readonly (readonly EquationGeometry[])[];
}

// Metrics in ems of the matrix size, from the default math face (2048 font units to the em).
/** One line: the typographic ascender, descender, and line gap of the face. */
const LINE_HEIGHT = 2401 / 2048;
/** The typographic ascender and descender: the least extent of an empty cell. */
const EMPTY_ASCENT = 1593 / 2048;
const EMPTY_DESCENT = 455 / 2048;
/** The advance of the placeholder square that an empty cell keeps room for. */
const PLACEHOLDER_WIDTH = 1882 / 2048;
/**
 * The largest spacing or column width, in points, that a file can ask for: the widest page.
 * A larger value draws as this one, so a file cannot make the geometry arbitrarily large.
 */
const MAX_SPACING_PT = 1584;

/** A spacing value of the file, in points, within {@link MAX_SPACING_PT}. */
function boundedPt(value: number): number {
  return Math.min(Math.max(value, 0), MAX_SPACING_PT);
}

/**
 * The least distance between the baselines of two rows (`m:rSpRule`, Part 1, 22.1.2.93,
 * with `m:rSp`, Part 1, 22.1.2.92). Rules 0, 1, and 2 take one, one and a half, and two
 * lines; rule 3 takes `m:rSp` twentieths of a point; rule 4 takes `m:rSp` half lines. A line is
 * the typographic ascender, descender, and line gap of the face.
 */
function rowPitch(spacing: EquationMatrixSpacing, em: number): number {
  const line = LINE_HEIGHT * em;
  switch (spacing.rule) {
    case 0:
      return line;
    case 1:
      return 1.5 * line;
    case 2:
      return 2 * line;
    case 3:
      // The text of Part 1, 22.1.2.92 says rule 3 counts points. Measured output of other DOCX
      // applications counts twentieths of a point, as `m:cGp` does, so this layout does too.
      return boundedPt(spacing.value / 20);
    case 4:
      return boundedPt((spacing.value / 2) * line);
  }
}

/**
 * The gap between two columns (`m:cGpRule`, Part 1, 22.1.2.19, with `m:cGp`, Part 1,
 * 22.1.2.18). Rules 0, 1, and 2 take one, one and a half, and two ems; rule 3 takes `m:cGp`
 * twentieths of a point; rule 4 takes `m:cGp` half ems.
 */
function columnGap(spacing: EquationMatrixSpacing, em: number): number {
  switch (spacing.rule) {
    case 0:
      return em;
    case 1:
      return 1.5 * em;
    case 2:
      return 2 * em;
    case 3:
      return boundedPt(spacing.value / 20);
    case 4:
      return boundedPt((spacing.value / 2) * em);
  }
}

/** A cell without text, such as an empty `m:e` or one whose runs have empty `m:t`. */
function isEmpty(expression: EquationExpression): boolean {
  if (expression.kind === 'row') return expression.items.every(isEmpty);
  return expression.kind === 'text' && expression.value === '';
}

/**
 * Lay out the `cells` of `expression`, row by row, at the matrix size `em`, with the math
 * axis `axis` above the baseline.
 *
 * Each column is as wide as its widest cell, and at least `m:cSp` (Part 1, 22.1.2.22). Its
 * cells take the column justification (`m:mcJc`, Part 1, 22.1.2.65), and the gap rule sets
 * the space between columns. Rows stack by their typographic extents, and two baselines are
 * never closer than the row spacing rule asks. An empty cell keeps the room of a placeholder,
 * whether or not `m:plcHide` (Part 1, 22.1.2.83) hides it, and draws nothing. The baseline
 * follows `m:baseJc` (Part 1, 22.1.2.9): the first or the last row's baseline for `top` and
 * `bottom`, or, for `center`, the baseline that centers the ink of the cells on the math axis.
 */
export function layoutMatrix(
  expression: MatrixExpression,
  cells: readonly (readonly EquationGeometry[])[],
  em: number,
  axis: number,
  measurer: TextMeasurer
): EquationMatrixGeometry {
  const empty = expression.rows.map((row) => row.map(isEmpty));
  const columnCount = cells[0]?.length ?? 0;
  const widths: number[] = [];
  for (let column = 0; column < columnCount; column++) {
    let width = boundedPt(expression.minColumnWidth / 20);
    cells.forEach((row, index) => {
      const cellWidth = empty[index]![column] ? PLACEHOLDER_WIDTH * em : row[column]!.box.width;
      width = Math.max(width, cellWidth);
    });
    widths.push(width);
  }
  const gap = columnGap(expression.columnGap, em);
  const extents = cells.map((row, index) =>
    row.reduce(
      (extent, cell, column) =>
        empty[index]![column]
          ? {
              ascent: Math.max(extent.ascent, EMPTY_ASCENT * em),
              descent: Math.max(extent.descent, EMPTY_DESCENT * em),
            }
          : {
              ascent: Math.max(extent.ascent, cell.baseline),
              descent: Math.max(extent.descent, cell.box.height - cell.baseline),
            },
      { ascent: 0, descent: 0 }
    )
  );
  const pitch = rowPitch(expression.rowSpacing, em);
  const baselines: number[] = [];
  extents.forEach((extent, index) => {
    const previous = extents[index - 1];
    baselines.push(
      previous
        ? baselines[index - 1]! + Math.max(pitch, previous.descent + extent.ascent)
        : extent.ascent
    );
  });
  let x = 0;
  const starts = widths.map((width, column) => {
    const start = x + (column > 0 ? gap : 0);
    x = start + width;
    return start;
  });
  let inkTop = Number.POSITIVE_INFINITY;
  let inkBottom = Number.NEGATIVE_INFINITY;
  const rows = cells.map((row, index) =>
    Object.freeze(
      row.map((cell, column) => {
        const room = widths[column]! - cell.box.width;
        const justification = equationMatrixColumnJustification(expression.columns, column);
        const offset = justification === 'left' ? 0 : justification === 'right' ? room : room / 2;
        if (!empty[index]![column]) {
          const ink = equationInk(cell, measurer);
          inkTop = Math.min(inkTop, baselines[index]! - ink.ascent);
          inkBottom = Math.max(inkBottom, baselines[index]! + ink.descent);
        }
        return shifted(cell, starts[column]! + offset, baselines[index]! - cell.baseline);
      })
    )
  );
  const last = baselines.length - 1;
  const height = baselines[last]! + extents[last]!.descent;
  if (!(inkTop <= inkBottom)) [inkTop, inkBottom] = [0, height];
  // Ink that reaches far below its own baseline cannot move the baseline out of the box.
  const baseline =
    expression.baseJustification === 'top'
      ? baselines[0]!
      : expression.baseJustification === 'bottom'
        ? baselines[last]!
        : Math.min(Math.max((inkTop + inkBottom) / 2 + axis, 0), height);
  return Object.freeze({
    kind: 'matrix',
    box: box(0, 0, x, height),
    baseline,
    rows: Object.freeze(rows),
  });
}
