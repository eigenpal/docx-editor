// Body text on the right of a floating table (`w:tblpPr`, CT_TblPPr, ECMA-376 Part 1 §17.4.57)
// keeps `w:rightFromText` (ST_TwipsMeasure, §22.9.2.14) from the outside of the side rules
// (`w:tblBorders`, CT_TblBorders, §17.4.38; `w:tcBorders`, CT_TcBorders, §17.4.66).
//
// The expected starts are captured mode-15 output for a fixed 210pt column, measured from the
// left edge of the text column.

import { describe, expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlElement, type OoxmlPart } from '../../store/index.ts';
import { createParagraphLayoutCache } from '../layout-cache.ts';
import type { PendingLine } from '../paragraph-flow.ts';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
  type SemanticLayout,
} from '../semantic-layout.ts';
import type { ParagraphFragmentRecord, TableFragmentRecord } from '../semantic-records.ts';
import { readTableStructure } from '../semantic-table.ts';
import { bodyFloatPosition } from '../table-float-trailing-edge.ts';
import { floatingTableZone } from '../table-wrap-zone.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const GRID = 4200;
/** A side rule width in points, `nil` for a side the file turns off, or `-` for no element. */
type Side = number | 'nil' | '-';

const p = (text: string) =>
  '<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="exact"/></w:pPr>' +
  `<w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const edge = (name: string, side: Side) =>
  side === '-'
    ? ''
    : side === 'nil'
      ? `<w:${name} w:val="nil"/>`
      : `<w:${name} w:val="single" w:sz="${side * 8}" w:space="0" w:color="auto"/>`;
const borders = (element: string, inner: string) =>
  inner ? `<w:${element}>${inner}</w:${element}>` : '';

interface Shape {
  readonly left?: Side;
  readonly right?: Side;
  /** The element that states the side rules. */
  readonly level?: 'table' | 'cell';
  readonly rightFromText?: number;
  /** The horizontal attributes of `w:tblpPr`. */
  readonly anchor?: string;
  /** Left and right default cell margins in twips. */
  readonly margin?: number;
  /** All six table borders, in points, in place of the two sides. */
  readonly grid?: number;
  /** `w:tblPr` children between `w:tblpPr` and `w:tblW`. */
  readonly before?: string;
  /** `w:tblPr` children between `w:tblW` and `w:tblBorders`. */
  readonly spacing?: string;
  readonly rows?: string;
}

const row = (sides = '') =>
  '<w:tr><w:trPr><w:trHeight w:val="800" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>' +
  `<w:tcW w:w="${GRID}" w:type="dxa"/>${borders('tcBorders', sides)}</w:tcPr>${p('Cell')}</w:tc></w:tr>`;

function table(shape: Shape = {}): string {
  const { left = '-', right = '-', level = 'table', margin } = shape;
  const sides = edge('left', left) + edge('right', right);
  const all =
    shape.grid === undefined
      ? sides
      : ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
          .map((name) => edge(name, shape.grid!))
          .join('');
  const distance =
    shape.rightFromText === undefined ? '' : ` w:rightFromText="${shape.rightFromText}"`;
  return (
    `<w:tbl><w:tblPr><w:tblpPr${distance} w:vertAnchor="text" ${shape.anchor ?? 'w:horzAnchor="text" w:tblpX="1"'} w:tblpY="1"/>` +
    `${shape.before ?? ''}<w:tblW w:w="${GRID}" w:type="dxa"/>${shape.spacing ?? ''}` +
    `${level === 'table' ? borders('tblBorders', all) : ''}<w:tblLayout w:type="fixed"/>` +
    (margin === undefined
      ? ''
      : `<w:tblCellMar><w:left w:w="${margin}" w:type="dxa"/><w:right w:w="${margin}" w:type="dxa"/></w:tblCellMar>`) +
    `</w:tblPr><w:tblGrid><w:gridCol w:w="${GRID}"/></w:tblGrid>` +
    `${shape.rows ?? row(level === 'cell' ? sides : '')}</w:tbl>`
  );
}

function part(body: string): OoxmlPart {
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
}
const documentOf = (shape: Shape) => part(table(shape) + p('word '.repeat(60)));

const optionsFor = (compatibilityMode?: number) => ({
  measurer: createFixedMeasurer(6, 12),
  geometry: { width: 468, height: 400, margin: { top: 0, right: 0, bottom: 0, left: 0 } },
  ...(compatibilityMode === undefined ? {} : { compatibilityMode }),
});

function placed(layout: SemanticLayout) {
  const fragments = layout.pages[0]!.fragments;
  const float = fragments.find((f): f is TableFragmentRecord => f.kind === 'table')!;
  const text = fragments.find((f): f is ParagraphFragmentRecord => f.kind === 'paragraph')!;
  return {
    float,
    gridRight: float.box.x + float.box.width,
    textStart: text.lines[0]!.spans[0]!.box.x,
  };
}
const render = (shape: Shape, mode?: number) =>
  placed(layoutSemanticDocument(documentOf(shape), 0, optionsFor(mode)));

function bodyOf(source: OoxmlPart): OoxmlElement {
  return source.root.children.find((node) => node.kind === 'body') as OoxmlElement;
}
function edgeOf(shape: Shape, mode = 15) {
  const node = bodyOf(documentOf(shape)).children[0]!;
  const structure = readTableStructure(node, 468, 0, undefined, 'all-markup', undefined, mode)!;
  const position = bodyFloatPosition(structure, mode);
  expect(bodyFloatPosition(structure, mode)).toBe(position);
  if (position?.trailingEdgePt === undefined) expect(position).toBe(structure.float);
  return position?.trailingEdgePt;
}

/** Left side, right side, and the text start with a distance of 187 twips and of zero. */
const SIDES: readonly (readonly [Side, Side, number, number])[] = [
  ['-', '-', 220.1, 211.25],
  ['-', 2, 220.35, 211.5],
  [2, '-', 221.1, 212.25],
  ['nil', 2, 220.35, 211.5],
  [2, 'nil', 220.35, 211.5],
  [1, 4, 221.85, 213],
  [4, 1, 221.85, 213],
  [4, 4, 223.35, 214.5],
  [1, 1, 220.35, 211.5],
  ['nil', 'nil', 219.35, 210.5],
];

describe('mode 15 text on the right of a floating table', () => {
  for (const level of ['table', 'cell'] as const)
    for (const [left, right, spaced, touching] of SIDES)
      test(`${level} sides ${left} and ${right} hold the text off their outside`, () => {
        const shape = { left, right, level };
        expect(render({ ...shape, rightFromText: 187 }, 15).textStart).toBeCloseTo(spaced, 3);
        expect(render({ ...shape, rightFromText: 0 }, 15).textStart).toBeCloseTo(touching, 3);
      });

  test('a grid of half-point rules takes half of each side rule', () => {
    expect(render({ grid: 0.5, rightFromText: 187 }, 15).textStart).toBeCloseTo(219.85, 3);
  });

  test('a distance below half a point counts as half a point', () => {
    for (const [distance, start] of [
      [undefined, 211.25],
      [1, 211.25],
      [10, 211.25],
      [15, 211.5],
      [20, 211.75],
      [30, 212.25],
      [100, 215.75],
      [300, 225.75],
    ] as const)
      expect(render({ rightFromText: distance }, 15).textStart).toBeCloseTo(start, 3);
  });

  test('the horizontal anchor and the cell margins do not change the start', () => {
    for (const anchor of ['', 'w:horzAnchor="text" w:tblpX="1"'])
      for (const margin of [undefined, 0, 108])
        for (const [left, right, spaced] of SIDES)
          expect(
            render({ left, right, anchor, margin, rightFromText: 187 }, 15).textStart
          ).toBeCloseTo(spaced, 3);
  });

  test('a border or distance edit gives the same warm and cold layout', () => {
    const initial = documentOf({ left: 1, right: 1, rightFromText: 187 });
    const body = bodyOf(initial);
    // Only the table changes, so the paragraph keeps its identity and its cached lines.
    const withTable = (shape: Shape): OoxmlPart => {
      const next = bodyOf(documentOf(shape)).children[0]!;
      const children = body.children.map((child, index) => (index === 0 ? next : child));
      return {
        ...initial,
        root: {
          ...initial.root,
          children: initial.root.children.map((node) =>
            node === body ? { ...body, children } : node
          ),
        } as OoxmlPart['root'],
      };
    };
    const session = createLayoutSession();
    const cache = createParagraphLayoutCache<readonly PendingLine[]>();
    const options = optionsFor(15);
    for (const [revision, [source, start]] of (
      [
        [initial, 220.35],
        [withTable({ left: 1, right: 4, rightFromText: 187 }), 221.85],
        [withTable({ left: 1, right: 'nil', rightFromText: 187 }), 219.85],
        [withTable({ left: 1, right: '-', rightFromText: 187 }), 220.6],
        [withTable({ left: 1, right: 1, rightFromText: 10 }), 211.5],
        [initial, 220.35],
      ] as const
    ).entries()) {
      const warm = layoutSemanticDocument(source, revision, { ...options, session, cache });
      expect(warm.pages).toEqual(layoutSemanticDocument(source, revision, options).pages);
      expect(placed(warm).textStart).toBeCloseTo(start, 3);
    }
  });
});

describe('shapes that keep the plain edge', () => {
  test('legacy modes add the full right rule to a stated distance', () => {
    for (const mode of [undefined, 14]) {
      const bordered = render({ grid: 1, margin: 0, rightFromText: 187 }, mode);
      expect(bordered.textStart).toBeCloseTo(bordered.gridRight + 1 + 9.35, 6);
      const plain = render({ margin: 0 }, mode);
      expect(plain.textStart).toBeCloseTo(plain.gridRight, 6);
    }
  });

  test('a table outside the measured shapes has no trailing edge', () => {
    expect(edgeOf({ left: 1, right: 4 })).toBeCloseTo(2.5, 6);
    expect(edgeOf({ left: 1, right: 4 }, 14)).toBeUndefined();
    expect(edgeOf({ before: '<w:bidiVisual/>' })).toBeUndefined();
    expect(edgeOf({ spacing: '<w:tblCellSpacing w:w="40" w:type="dxa"/>' })).toBeUndefined();
    // Rows whose right sides differ, and a side rule that is not one line.
    expect(edgeOf({ rows: row(edge('right', 4)) + row() })).toBeUndefined();
    expect(edgeOf({ rows: row(edge('right', 1).replace('"single"', '"double"')) })).toBeUndefined();
  });

  test('the left passage and the band that places other tables keep their edges', () => {
    const { float } = render({ left: 1, right: 4, rightFromText: 187 }, 15);
    const wrap = float.floatingWrap!;
    expect(wrap.float.trailingEdgePt).toBeCloseTo(2.5, 6);
    const zoneOf = (position: typeof wrap.float) =>
      floatingTableZone(
        float,
        { ...wrap, float: position },
        { left: 0, width: 468, columnIndex: 0, pageFramed: false, reachesWhenSpanning: false }
      );
    const measured = zoneOf(wrap.float);
    const old = zoneOf({ ...wrap.float, trailingEdgePt: undefined });
    expect(measured.verticalBand).toEqual(old.verticalBand);
    expect(measured.input.contentBounds.x).toBe(old.input.contentBounds.x);
    expect(measured.input.contentBounds.width).toBeCloseTo(float.box.width + 2.5, 6);
    expect(old.input.contentBounds.width).toBeCloseTo(float.box.width + 4, 6);
  });
});
