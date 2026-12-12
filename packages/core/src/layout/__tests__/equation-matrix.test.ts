// `m:m` (ECMA-376 Part 1, 22.1.2.60) geometry: aligned columns, column gaps, row spacing
// rules, empty cells, the baseline that `m:baseJc` picks, and a delimiter around it.

import { describe, expect, test } from 'bun:test';
import {
  OFFICE_MATH_NAMESPACE_URI,
  WML_NAMESPACE_URI,
  readOoxmlPart,
  type OoxmlPart,
} from '@docx-editor.dev/core/store';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { equationInk } from '../equation-ink.ts';
import type { EquationDelimiterGeometry } from '../equation-delimiter.ts';
import type { EquationGeometry } from '../equation-layout.ts';
import type { EquationMatrixGeometry } from '../equation-matrix.ts';
import { layoutSemanticDocument } from '../semantic-layout.ts';
import { linesOf, type StyleSpanRecord, type TextMeasurer } from '../semantic-records.ts';

function load(body: string): OoxmlPart {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${WML_NAMESPACE_URI}" xmlns:m="${OFFICE_MATH_NAMESPACE_URI}">` +
      `<w:body>${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'app/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

const fixed = createFixedMeasurer(6, 14);
/** Glyph ink: lowercase letters and taller digits on the baseline, delimiters below it too. */
const measurer: TextMeasurer = {
  ...fixed,
  textOutline: (text, style) => {
    const fence = /^[()[\]{}|]$/u.test(text);
    return {
      path: null,
      ink: {
        left: 0,
        top: -style.fontSizePt * (fence ? 0.77 : /[0-9]/u.test(text) ? 0.7 : 0.48),
        right: fixed.measure(text, style),
        bottom: style.fontSizePt * (fence ? 0.23 : 0),
      },
    };
  },
};

/** The default 10pt structure size, and the metrics of the default math face. */
const EM = 10;
const LINE = (2401 / 2048) * EM;
const AXIS = (585 / 2048) * EM;
const PLACEHOLDER = (1882 / 2048) * EM;
/** One character of the fixed measurer at 10pt. */
const CH = (6 * EM) / 11;

const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
const cell = (content: string) => `<m:e>${content}</m:e>`;
const matrix = (properties: string, ...rows: string[][]) =>
  `<m:m>${properties ? `<m:mPr>${properties}</m:mPr>` : ''}` +
  rows.map((cells) => `<m:mr>${cells.map(cell).join('')}</m:mr>`).join('') +
  '</m:m>';
const columns = (...groups: [number, string][]) =>
  '<m:mcs>' +
  groups
    .map(
      ([count, justification]) =>
        `<m:mc><m:mcPr><m:count m:val="${count}"/><m:mcJc m:val="${justification}"/></m:mcPr></m:mc>`
    )
    .join('') +
  '</m:mcs>';
const parens = (content: string) => `<m:d><m:e>${content}</m:e></m:d>`;
const paragraph = (math: string) => `<w:p><m:oMath>${math}</m:oMath></w:p>`;

function equationSpan(math: string): StyleSpanRecord {
  const span = linesOf(layoutSemanticDocument(load(paragraph(math)), 1, { measurer }))
    .flatMap((line) => line.spans)
    .find((candidate) => candidate.equation);
  if (!span) throw new Error('missing equation span');
  return span;
}

function find<T extends EquationGeometry>(node: EquationGeometry, kind: T['kind']): T | null {
  if (node.kind === kind) return node as T;
  const parts =
    node.kind === 'row'
      ? node.items
      : node.kind === 'delimiter'
        ? node.items
        : node.kind === 'matrix'
          ? node.rows.flat()
          : [];
  for (const part of parts) {
    const found = find<T>(part, kind);
    if (found) return found;
  }
  return null;
}

function matrixOf(math: string): EquationMatrixGeometry {
  const found = find<EquationMatrixGeometry>(equationSpan(math).equation!.geometry, 'matrix');
  if (!found) throw new Error('no matrix');
  return found;
}

/** The baseline of each row, from the top of the matrix. */
const baselines = (geometry: EquationMatrixGeometry) =>
  geometry.rows.map((cells) => cells[0]!.box.y + cells[0]!.baseline);

describe('m:m layout', () => {
  test('cells align in columns one em apart, and rows one line apart', () => {
    const geometry = matrixOf(
      matrix(columns([2, 'center']), [run('a'), run('bbb')], [run('cc'), run('d')])
    );
    const [[a, b], [c, d]] = geometry.rows as EquationGeometry[][];
    // Each column is as wide as its widest cell.
    const center = (node: EquationGeometry) => node.box.x + node.box.width / 2;
    expect(center(a!)).toBeCloseTo(center(c!), 6);
    expect(center(b!)).toBeCloseTo(center(d!), 6);
    expect(c!.box.x).toBeCloseTo(0, 6);
    expect(b!.box.x).toBeCloseTo(c!.box.width + EM, 6);
    expect(geometry.box.width).toBeCloseTo(c!.box.width + EM + b!.box.width, 6);
    const [first, second] = baselines(geometry);
    expect(second! - first!).toBeCloseTo(LINE, 6);
  });

  test('column justification places each cell in its column', () => {
    const geometry = matrixOf(
      matrix(
        columns([1, 'left'], [1, 'center'], [1, 'right']),
        [run('1'), run('1'), run('1')],
        [run('456'), run('456'), run('456')]
      )
    );
    const [top, bottom] = geometry.rows as EquationGeometry[][];
    expect(top![0]!.box.x).toBeCloseTo(bottom![0]!.box.x, 6);
    expect(top![1]!.box.x + CH / 2).toBeCloseTo(bottom![1]!.box.x + (3 * CH) / 2, 6);
    expect(top![2]!.box.x + CH).toBeCloseTo(bottom![2]!.box.x + 3 * CH, 6);
  });

  test('column gap rules and the least column width', () => {
    const gapOf = (properties: string) => {
      const [[left, right]] = matrixOf(matrix(properties, [run('x'), run('y')]))
        .rows as EquationGeometry[][];
      return right!.box.x - (left!.box.x + left!.box.width);
    };
    expect(gapOf('')).toBeCloseTo(EM, 6);
    expect(gapOf('<m:cGpRule m:val="1"/>')).toBeCloseTo(1.5 * EM, 6);
    expect(gapOf('<m:cGpRule m:val="2"/>')).toBeCloseTo(2 * EM, 6);
    // Exactly: twentieths of a point. Multiple: half ems.
    expect(gapOf('<m:cGpRule m:val="3"/><m:cGp m:val="360"/>')).toBeCloseTo(18, 6);
    expect(gapOf('<m:cGpRule m:val="4"/><m:cGp m:val="6"/>')).toBeCloseTo(3 * EM, 6);
    // m:cGp applies only with rules 3 and 4.
    expect(gapOf('<m:cGp m:val="360"/>')).toBeCloseTo(EM, 6);
    // A file cannot make a gap wider than the widest page.
    expect(gapOf('<m:cGpRule m:val="3"/><m:cGp m:val="4294967295"/>')).toBeCloseTo(1584, 6);
    expect(gapOf('<m:cGpRule m:val="4"/><m:cGp m:val="4294967295"/>')).toBeCloseTo(1584, 6);
    // m:cSp is the least column width, in twentieths of a point; the cell centers in it.
    const wide = matrixOf(matrix('<m:cSp m:val="720"/>', [run('x'), run('y')]));
    const [[x, y]] = wide.rows as EquationGeometry[][];
    expect(x!.box.x).toBeCloseTo((36 - x!.box.width) / 2, 6);
    expect(y!.box.x - x!.box.x).toBeCloseTo(36 + EM, 6);
    // A file cannot make a column wider than the widest page.
    const huge = matrixOf(matrix('<m:cSp m:val="4294967295"/>', [run('x')]));
    expect(huge.box.width).toBeCloseTo(1584, 6);
  });

  test('row spacing rules set the least distance between baselines', () => {
    const pitchOf = (properties: string) => {
      const [first, second] = baselines(matrixOf(matrix(properties, [run('1')], [run('2')])));
      return second! - first!;
    };
    expect(pitchOf('<m:rSpRule m:val="1"/>')).toBeCloseTo(1.5 * LINE, 6);
    expect(pitchOf('<m:rSpRule m:val="2"/>')).toBeCloseTo(2 * LINE, 6);
    // Exactly: twentieths of a point. Multiple: half lines.
    expect(pitchOf('<m:rSpRule m:val="3"/><m:rSp m:val="400"/>')).toBeCloseTo(20, 6);
    expect(pitchOf('<m:rSpRule m:val="4"/><m:rSp m:val="6"/>')).toBeCloseTo(3 * LINE, 6);
    // A file cannot move rows further apart than the widest page.
    expect(pitchOf('<m:rSpRule m:val="3"/><m:rSp m:val="4294967295"/>')).toBeCloseTo(1584, 6);
    expect(pitchOf('<m:rSpRule m:val="4"/><m:rSp m:val="4294967295"/>')).toBeCloseTo(1584, 6);
    // Rows never come closer than their typographic extents.
    const packed = pitchOf('<m:rSpRule m:val="3"/><m:rSp m:val="20"/>');
    expect(packed).toBeCloseTo(((1593 + 455) / 2048) * EM, 6);
    expect(pitchOf('<m:rSpRule m:val="4"/><m:rSp m:val="1"/>')).toBeCloseTo(packed, 6);
  });

  test('a tall cell pushes the next row down past one line', () => {
    const fraction = `<m:f><m:num>${run('1')}</m:num><m:den>${run('2')}</m:den></m:f>`;
    const geometry = matrixOf(matrix('', [fraction], [fraction]));
    const [first, second] = baselines(geometry);
    const [[top], [bottom]] = geometry.rows as EquationGeometry[][];
    expect(second! - first!).toBeGreaterThan(LINE);
    expect(second! - first!).toBeCloseTo(top!.box.height - top!.baseline + bottom!.baseline, 6);
  });

  test('an empty cell keeps the room of a placeholder and draws nothing', () => {
    // A cell whose run has no text is empty too.
    const blank = matrixOf(matrix('', ['<m:r><m:t></m:t></m:r>', run('1')]));
    expect(blank.box.width).toBeCloseTo(PLACEHOLDER + EM + blank.rows[0]![1]!.box.width, 6);
    for (const hide of ['', '<m:plcHide/>']) {
      const geometry = matrixOf(matrix(hide, [run('1'), ''], ['', run('1')]));
      const [[one, empty]] = geometry.rows as EquationGeometry[][];
      expect(empty).toMatchObject({ kind: 'row', items: [] });
      expect(geometry.box.width).toBeCloseTo(2 * PLACEHOLDER + EM, 6);
      expect(one!.box.x).toBeCloseTo((PLACEHOLDER - CH) / 2, 6);
    }
  });

  test('m:baseJc puts the first or the last row on the baseline, or centers the ink on the axis', () => {
    const rows = [[run('1')], [run('2')], [run('3')]];
    const top = matrixOf(matrix('<m:baseJc m:val="top"/>', ...rows));
    expect(top.baseline).toBeCloseTo(baselines(top)[0]!, 6);
    const bottom = matrixOf(matrix('<m:baseJc m:val="bottom"/>', ...rows));
    expect(bottom.baseline).toBeCloseTo(baselines(bottom)[2]!, 6);
    for (const properties of ['', '<m:baseJc m:val="center"/>']) {
      const centered = matrixOf(matrix(properties, ...rows));
      const ink = equationInk(centered, measurer);
      expect(ink.ascent - AXIS).toBeCloseTo(ink.descent + AXIS, 6);
    }
    // Inline, the first row of a top-aligned matrix shares the baseline of the text before it.
    const geometry = equationSpan(run('a') + matrix('<m:baseJc m:val="top"/>', ...rows)).equation!
      .geometry;
    if (geometry.kind !== 'row') throw new Error(geometry.kind);
    const [a, placed] = geometry.items as [EquationGeometry, EquationMatrixGeometry];
    expect(placed.box.y + baselines(placed)[0]!).toBeCloseTo(a.box.y + a.baseline, 6);
  });

  test('a delimiter grows over the whole matrix, evenly about the math axis', () => {
    const geometry = find<EquationDelimiterGeometry>(
      equationSpan(parens(matrix('', [run('1')], [run('2')], [run('3')]))).equation!.geometry,
      'delimiter'
    )!;
    const content = equationInk(geometry.items[0]!, measurer);
    const contentTop = geometry.baseline - geometry.items[0]!.box.y - geometry.items[0]!.baseline;
    for (const fence of geometry.fences) {
      expect(fence.stretch?.scale).toBeGreaterThan(2);
      const ink = equationInk(fence, measurer);
      const fenceTop = geometry.baseline - (fence.box.y + fence.baseline) + ink.ascent;
      expect(fenceTop).toBeGreaterThanOrEqual(contentTop + content.ascent - 1e-6);
    }
  });

  test('a matrix raises its line to the ink of its top row', () => {
    const lineOf = (math: string) =>
      linesOf(layoutSemanticDocument(load(paragraph(math)), 1, { measurer }))[0]!.box.height;
    expect(lineOf(matrix('', [run('1')], [run('2')], [run('3')]))).toBeGreaterThan(
      lineOf(run('1'))
    );
  });
});
