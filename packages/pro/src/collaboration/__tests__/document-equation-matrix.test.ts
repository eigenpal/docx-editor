/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
// Matrices (`m:m`, ECMA-376 Part 1, 22.1.2.60) in an equation. They draw from the shared tree, so
// both peers draw the same rows and columns through edits, history, deletion, reconnect and
// reopen, and saving keeps the `m:m` markup.
import { expect, test } from 'bun:test';
import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { strFromU8, unzipSync } from 'fflate';
import {
  mountPaginatedSurface,
  type PaginatedSurface,
} from '../../../../core/src/editor/paginated-surface.ts';
import { linesOf, type TextMeasurer } from '@docx-editor.dev/core/layout';
import type { EquationExpression } from '@docx-editor.dev/core/store';
import { createPeerHarness, zipDocument, type Peer } from './document-peer-support.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const measurer: TextMeasurer = {
  measure: (text, style) => Array.from(text).length * style.fontSizePt * 0.5,
  lineMetrics: (style) => ({ height: style.fontSizePt * 1.15, baseline: style.fontSizePt * 0.9 }),
};
const cell = (text: string) => `<m:e><m:r><m:t>${text}</m:t></m:r></m:e>`;
const MATRIX =
  '<m:m><m:mPr><m:baseJc m:val="top"/><m:rSpRule m:val="2"/><m:mcs><m:mc><m:mcPr>' +
  '<m:count m:val="2"/><m:mcJc m:val="right"/></m:mcPr></m:mc></m:mcs></m:mPr>' +
  `<m:mr>${cell('a')}${cell('bb')}</m:mr><m:mr>${cell('cc')}${cell('d')}</m:mr></m:m>`;
const source = () =>
  zipDocument(
    `<w:p xmlns:m="${M}"><w:r><w:t>A</w:t></w:r><m:oMath>` +
      `<m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr><m:e>${MATRIX}</m:e></m:d>` +
      '</m:oMath><w:r><w:t>Z</w:t></w:r></w:p>'
  );

interface View {
  surface: PaginatedSurface;
  container: HTMLElement;
}

function open(bytes: Uint8Array, peer?: Peer): View {
  peer?.detach();
  const container = document.createElement('div');
  document.body.append(container);
  const opened = mountPaginatedSurface(container, bytes, {
    scale: 1,
    measurer,
    ...(peer ? { collaborationModel: { session: peer.room.session } } : {}),
  });
  if (!opened.ok) throw new Error(opened.reason);
  return { surface: opened.surface, container };
}

const xml = (view: View) => strFromU8(unzipSync(view.surface.save())['word/document.xml']!);
const text = (view: View) => view.surface.session.bodyText().split('\n')[0];
const geometry = (view: View) =>
  linesOf(view.surface.layout()).map((line) => ({
    box: line.box,
    spans: line.spans.map((span) => ({ box: span.box, equation: span.equation?.geometry })),
  }));

function select(view: View, offset: number, end = offset) {
  const paragraphId = view.surface.session.paragraphIds()[0]!;
  view.surface.setSelection({
    anchor: { paragraphId, offset },
    head: { paragraphId, offset: end },
  });
}

/** The equation draws a bracketed two-by-two matrix, and the source keeps the matrix. */
function drawn(view: View) {
  const equation = linesOf(view.surface.layout())[0]!.spans.find(
    (span) => span.equation
  )!.equation!;
  const shape = JSON.stringify(equation.geometry);
  expect(shape).toContain('"kind":"delimiter"');
  expect(shape).toContain('"kind":"matrix"');
  expect(shape).not.toContain('"kind":"fallback"');
  expect(xml(view)).toContain(MATRIX);
}

function destroy(view: View) {
  view.surface.destroy();
  view.container.remove();
}

test('two shared editors draw an equation matrix through edits, history, deletion, reconnect and reopen', async () => {
  const harness = createPeerHarness('equation-matrix', {
    offlineEditing: true,
  });
  const views: View[] = [];
  try {
    const peers = await harness.pair(source());
    const left = open(peers.alice.room.document, peers.alice);
    const right = open(peers.bob.room.document, peers.bob);
    views.push(left, right);
    const same = (expected: string, hasEquation = true) => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
      expect(text(left)).toBe(expected);
      expect(text(right)).toBe(expected);
      expect(xml(left)).toBe(xml(right));
      expect(geometry(left)).toEqual(geometry(right));
      if (hasEquation) {
        drawn(left);
        drawn(right);
      }
    };
    same('A￼Z');
    // Compact syntax cannot spell this matrix's properties, so the popover refuses the rewrite.
    select(left, 1);
    const equation = left.surface.equations.equationAtCaret()!;
    expect(left.surface.equations.applyEquation(equation.id, 'x+y')).toBe(false);
    same('A￼Z');

    peers.pause();
    select(left, 0);
    select(right, 3);
    left.surface.type('L');
    right.surface.type('R');
    peers.resume();
    same('LA￼ZR');
    left.surface.undo();
    same('A￼ZR');
    left.surface.redo();
    same('LA￼ZR');

    // One peer deletes the equation while the other types beside it.
    peers.pause();
    select(left, 2, 3);
    select(right, 5);
    left.surface.deleteForward();
    right.surface.type('C');
    peers.resume();
    same('LAZRC', false);
    left.surface.undo();
    same('LA￼ZRC');

    const reopened = open(left.surface.save());
    views.push(reopened);
    drawn(reopened);
    expect(xml(reopened)).toBe(xml(left));

    destroy(right);
    views.splice(views.indexOf(right), 1);
    harness.leave(peers.bob);
    select(left, 6);
    left.surface.type('D');
    const joined = await harness.join(peers.alice, 'joined');
    const third = open(joined.room.document, joined);
    views.push(third);
    expect(text(third)).toBe(text(left));
    expect(geometry(third)).toEqual(geometry(left));
    expect(xml(third)).toBe(xml(left));
    drawn(third);
  } finally {
    for (const view of views) destroy(view);
    harness.cleanup();
  }
}, 10000);

/** The expression with the last cell of the matrix replaced by `value`. */
function withLastCell(expression: EquationExpression, value: string): EquationExpression {
  if (expression.kind === 'row' || expression.kind === 'delimiter') {
    return { ...expression, items: expression.items.map((item) => withLastCell(item, value)) };
  }
  if (expression.kind !== 'matrix') return expression;
  const rows = expression.rows.map((row) => [...row]);
  rows[rows.length - 1]![rows[0]!.length - 1] = { kind: 'text', value };
  return { ...expression, rows };
}

test('a matrix cell that one shared editor changes through its expression replicates, undoes, and reopens', async () => {
  const harness = createPeerHarness('equation-matrix-expression', { offlineEditing: true });
  const views: View[] = [];
  try {
    const peers = await harness.pair(source());
    const left = open(peers.alice.room.document, peers.alice);
    const right = open(peers.bob.room.document, peers.bob);
    views.push(left, right);
    const same = (expected: string, cell: string) => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
      expect(text(left)).toBe(expected);
      expect(text(right)).toBe(expected);
      expect(xml(left)).toBe(xml(right));
      expect(geometry(left)).toEqual(geometry(right));
      expect(xml(left)).toContain(`<m:t>${cell}</m:t></m:r></m:e></m:mr></m:m>`);
      expect(xml(left)).toContain('<m:baseJc m:val="top"/>');
    };
    select(left, 1);
    const equation = left.surface.equations.equationAtCaret()!;
    const changed = withLastCell(equation.expression, 'x');

    // The edit and a keystroke of the other peer cross.
    peers.pause();
    select(right, 3);
    expect(left.surface.equations.applyEquation(equation.id, changed)).toBe(true);
    right.surface.type('R');
    peers.resume();
    same('A￼ZR', 'x');
    expect(right.surface.equations.equationById(equation.id)!.expression).toEqual(
      left.surface.equations.equationById(equation.id)!.expression
    );

    // One undo step takes the whole equation back, on both peers.
    left.surface.undo();
    same('A￼ZR', 'd');
    left.surface.redo();
    same('A￼ZR', 'x');

    // A refused expression changes nothing.
    const ragged = withLastCell(equation.expression, 'y');
    const broken = JSON.parse(
      JSON.stringify(ragged).replace('"rows":[[', '"rows":[[{"kind":"text","value":"e"},')
    ) as EquationExpression;
    expect(left.surface.equations.applyEquation(equation.id, broken)).toBe(false);
    same('A￼ZR', 'x');

    const reopened = open(left.surface.save());
    views.push(reopened);
    expect(xml(reopened)).toBe(xml(left));
    select(reopened, 1);
    expect(reopened.surface.equations.equationAtCaret()!.expression).toEqual(
      left.surface.equations.equationById(equation.id)!.expression
    );
  } finally {
    for (const view of views) destroy(view);
    harness.cleanup();
  }
}, 10000);

/** The expression with cell (`row`, `column`) of its matrix replaced by `value`. */
function withCell(
  expression: EquationExpression,
  row: number,
  column: number,
  value: string
): EquationExpression {
  if (expression.kind === 'row' || expression.kind === 'delimiter') {
    return {
      ...expression,
      items: expression.items.map((item) => withCell(item, row, column, value)),
    };
  }
  if (expression.kind !== 'matrix') return expression;
  const rows = expression.rows.map((cells, index) =>
    index === row
      ? cells.map((cell, at) => (at === column ? { kind: 'text', value } : cell))
      : cells
  ) as EquationExpression[][];
  return { ...expression, rows };
}

const largeSource = (size: number) =>
  zipDocument(
    `<w:p xmlns:m="${M}"><w:r><w:t>A</w:t></w:r><m:oMath><m:d><m:e><m:m>` +
      Array.from(
        { length: size },
        (_, row) =>
          '<m:mr>' +
          Array.from({ length: size }, (_, column) =>
            cell(String.fromCharCode(97 + ((row * size + column) % 26)))
          ).join('') +
          '</m:mr>'
      ).join('') +
      '</m:m></m:e></m:d></m:oMath><w:r><w:t>Z</w:t></w:r></w:p>'
  );

test('a one-cell expression edit adds one node record, and peers that edit different cells merge', async () => {
  const harness = createPeerHarness('equation-matrix-cells', { offlineEditing: true });
  const views: View[] = [];
  try {
    const peers = await harness.pair(largeSource(16));
    const left = open(peers.alice.room.document, peers.alice);
    const right = open(peers.bob.room.document, peers.bob);
    views.push(left, right);
    const flush = () => {
      peers.alice.room.session.flushPendingJournals();
      peers.bob.room.session.flushPendingJournals();
    };
    select(left, 1);
    select(right, 1);
    const id = left.surface.equations.equationAtCaret()!.id;
    const nodes = () => peers.alice.room.session.resourceUsage().nodes;

    // One cell of a 16 by 16 matrix: only the changed text value is a new node record.
    const before = nodes();
    const read = left.surface.equations.equationById(id)!.expression;
    expect(left.surface.equations.applyEquation(id, withCell(read, 0, 0, 'x'))).toBe(true);
    flush();
    expect(nodes() - before).toBe(1);
    expect(xml(right)).toContain('<m:t>x</m:t>');

    // Concurrent edits of two different cells merge into one matrix.
    peers.pause();
    const leftRead = left.surface.equations.equationById(id)!.expression;
    const rightRead = right.surface.equations.equationById(id)!.expression;
    expect(left.surface.equations.applyEquation(id, withCell(leftRead, 3, 4, 'L'))).toBe(true);
    expect(right.surface.equations.applyEquation(id, withCell(rightRead, 9, 2, 'R'))).toBe(true);
    peers.resume();
    flush();
    for (const view of [left, right]) {
      const saved = xml(view);
      expect(saved.match(/<m:oMath[ >]/g)).toHaveLength(1);
      expect(saved.match(/<m:m>/g)).toHaveLength(1);
      expect(saved).toContain('<m:t>L</m:t>');
      expect(saved).toContain('<m:t>R</m:t>');
    }
    expect(xml(left)).toBe(xml(right));
    expect(geometry(left)).toEqual(geometry(right));
    const merged = left.surface.equations.equationById(id)!.expression;
    expect(JSON.stringify(merged)).toContain('"kind":"matrix"');
  } finally {
    for (const view of views) destroy(view);
    harness.cleanup();
  }
}, 20000);

const smallSource = (math: string) =>
  zipDocument(
    `<w:p xmlns:m="${M}"><w:r><w:t>A</w:t></w:r><m:oMath>${math}</m:oMath>` +
      '<w:r><w:t>Z</w:t></w:r></w:p>'
  );
const cells3x2 = (rows: string[][]) =>
  '<m:d><m:e><m:m>' +
  rows.map((row) => `<m:mr>${row.map(cell).join('')}</m:mr>`).join('') +
  '</m:m></m:e></m:d>';

async function pairOn(name: string, bytes: Uint8Array) {
  const harness = createPeerHarness(name, { offlineEditing: true });
  const peers = await harness.pair(bytes);
  const left = open(peers.alice.room.document, peers.alice);
  const right = open(peers.bob.room.document, peers.bob);
  select(left, 1);
  select(right, 1);
  const id = left.surface.equations.equationAtCaret()!.id;
  const settle = () => {
    peers.alice.room.session.flushPendingJournals();
    peers.bob.room.session.flushPendingJournals();
    expect(xml(left)).toBe(xml(right));
  };
  return { harness, peers, left, right, id, settle };
}

/** The cell texts of the one matrix in the saved document, row by row. */
function cellsOf(view: View): string[][] {
  const matrix = xml(view).match(/<m:m>(.*)<\/m:m>/)![1]!;
  return [...matrix.matchAll(/<m:mr>(.*?)<\/m:mr>/g)].map((row) =>
    [...row[1]!.matchAll(/<m:e>(.*?)<\/m:e>/g)].map((entry) =>
      [...entry[1]!.matchAll(/<m:t[^>]*>([^<]*)<\/m:t>/g)].map((t) => t[1]).join('')
    )
  );
}

test('two peers that replace the same slot and then both undo restore the source', async () => {
  for (const [math, edit] of [
    ['', 'fraction'],
    [
      cells3x2([
        ['a', 'b'],
        ['c', 'd'],
      ]),
      'matrix',
    ],
  ] as const) {
    const source =
      edit === 'fraction'
        ? smallSource(
            '<m:f><m:num><m:r><m:t>a</m:t></m:r></m:num><m:den><m:r><m:t>b</m:t></m:r></m:den></m:f>'
          )
        : smallSource(math);
    const { harness, peers, left, right, id, settle } = await pairOn(
      `equation-undo-${edit}`,
      source
    );
    try {
      const original = xml(left);
      peers.pause();
      if (edit === 'fraction') {
        expect(left.surface.equations.applyEquation(id, '{x}/{b}')).toBe(true);
        expect(right.surface.equations.applyEquation(id, '{y}/{b}')).toBe(true);
      } else {
        const read = left.surface.equations.equationById(id)!.expression;
        expect(left.surface.equations.applyEquation(id, withCell(read, 1, 0, 'x'))).toBe(true);
        expect(right.surface.equations.applyEquation(id, withCell(read, 1, 0, 'y'))).toBe(true);
      }
      peers.resume();
      settle();
      // The defined outcome of two replacements of one slot: both new values stay, in one slot.
      const slot =
        edit === 'matrix'
          ? cellsOf(left)[1]![0]!
          : xml(left).match(/<m:num><m:r><m:t>([^<]*)<\/m:t>/)![1]!;
      expect([...slot].sort().join('')).toBe('xy');
      left.surface.undo();
      settle();
      right.surface.undo();
      settle();
      // No duplicated letters: each undo removes only its own replacement.
      expect(xml(left)).toBe(original);
    } finally {
      for (const view of [left, right]) destroy(view);
      harness.cleanup();
    }
  }
}, 20000);

/** The expression with the rows of its matrix replaced by `rows(old rows)`. */
function withRows(
  expression: EquationExpression,
  rows: (cells: readonly (readonly EquationExpression[])[]) => EquationExpression[][]
): EquationExpression {
  if (expression.kind === 'row' || expression.kind === 'delimiter') {
    return { ...expression, items: expression.items.map((item) => withRows(item, rows)) };
  }
  return expression.kind === 'matrix' ? { ...expression, rows: rows(expression.rows) } : expression;
}

test('a cell edit stays in its cell while the other peer deletes or inserts a row', async () => {
  for (const change of ['delete', 'insert'] as const) {
    const { harness, peers, left, right, id, settle } = await pairOn(
      `equation-rows-${change}`,
      smallSource(
        cells3x2([
          ['a', 'b'],
          ['c', 'd'],
          ['e', 'f'],
        ])
      )
    );
    try {
      const read = left.surface.equations.equationById(id)!.expression;
      const text = (value: string): EquationExpression => ({ kind: 'text', value });
      peers.pause();
      expect(
        left.surface.equations.applyEquation(
          id,
          withRows(read, (rows) =>
            change === 'delete'
              ? rows.slice(1).map((row) => [...row])
              : [[text('n'), text('m')], ...rows.map((row) => [...row])]
          )
        )
      ).toBe(true);
      expect(right.surface.equations.applyEquation(id, withCell(read, 1, 0, 'C'))).toBe(true);
      peers.resume();
      settle();
      expect(cellsOf(left)).toEqual(
        change === 'delete'
          ? [
              ['C', 'd'],
              ['e', 'f'],
            ]
          : [
              ['n', 'm'],
              ['a', 'b'],
              ['C', 'd'],
              ['e', 'f'],
            ]
      );
    } finally {
      for (const view of [left, right]) destroy(view);
      harness.cleanup();
    }
  }
}, 20000);

test('a write that changes neighbor rows keeps the other peer edit in those rows', async () => {
  for (const changed of [2, 3] as const) {
    const { harness, peers, left, right, id, settle } = await pairOn(
      `equation-neighbor-rows-${changed}`,
      smallSource(
        cells3x2([
          ['a', 'b'],
          ['c', 'd'],
          ['e', 'f'],
        ])
      )
    );
    try {
      const read = left.surface.equations.equationById(id)!.expression;
      let mine = withCell(read, 0, 0, 'P');
      mine = withCell(mine, 1, 0, 'Q');
      if (changed === 3) mine = withCell(mine, 2, 0, 'R');
      peers.pause();
      expect(left.surface.equations.applyEquation(id, mine)).toBe(true);
      // Two rows: the other peer edits row 0, as in the review case; three rows: row 1.
      const row = changed === 2 ? 0 : 1;
      expect(right.surface.equations.applyEquation(id, withCell(read, row, 1, 'X'))).toBe(true);
      peers.resume();
      settle();
      expect(cellsOf(left)).toEqual([
        ['P', row === 0 ? 'X' : 'b'],
        ['Q', row === 1 ? 'X' : 'd'],
        [changed === 3 ? 'R' : 'e', 'f'],
      ]);
    } finally {
      for (const view of [left, right]) destroy(view);
      harness.cleanup();
    }
  }
}, 20000);

const ROWS_3X2 = cells3x2([
  ['a', 'b'],
  ['c', 'd'],
  ['e', 'f'],
]);

test('a row move keeps the other peer edit in the row that did not move', async () => {
  for (const edited of [1, 0] as const) {
    const { harness, peers, left, right, id, settle } = await pairOn(
      `equation-row-move-${edited}`,
      smallSource(ROWS_3X2)
    );
    try {
      const read = left.surface.equations.equationById(id)!.expression;
      peers.pause();
      const swapped = withRows(read, (rows) => [[...rows[2]!], [...rows[1]!], [...rows[0]!]]);
      expect(left.surface.equations.applyEquation(id, swapped)).toBe(true);
      expect(right.surface.equations.applyEquation(id, withCell(read, edited, 0, 'Y'))).toBe(true);
      peers.resume();
      settle();
      // An edit in the row that stays keeps its place. An edit in a moved row is lost with
      // that row: it never lands in the row that now holds other content.
      expect(cellsOf(left)).toEqual([
        ['e', 'f'],
        [edited === 1 ? 'Y' : 'c', 'd'],
        ['a', 'b'],
      ]);
    } finally {
      for (const view of [left, right]) destroy(view);
      harness.cleanup();
    }
  }
}, 20000);

test('two peers that delete the same row save the same bytes after one undoes', async () => {
  const { harness, peers, left, right, id, settle } = await pairOn(
    'equation-same-row-delete',
    smallSource(ROWS_3X2)
  );
  try {
    const read = left.surface.equations.equationById(id)!.expression;
    const removed = withRows(read, (rows) => rows.slice(1).map((row) => [...row]));
    peers.pause();
    expect(left.surface.equations.applyEquation(id, removed)).toBe(true);
    expect(right.surface.equations.applyEquation(id, removed)).toBe(true);
    peers.resume();
    settle();
    left.surface.undo();
    // `settle` compares the saved bytes of both peers.
    settle();
    expect(cellsOf(left)).toEqual([
      ['c', 'd'],
      ['e', 'f'],
    ]);
    // The paragraph declares the math namespace, so the written equation declares nothing.
    expect(xml(left)).toContain('<m:oMath>');
    right.surface.undo();
    settle();
    expect(cellsOf(right)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
      ['e', 'f'],
    ]);
  } finally {
    for (const view of [left, right]) destroy(view);
    harness.cleanup();
  }
}, 20000);

/** The matrix of the issue: default properties, a centered column group, and parentheses. */
const ISSUE_MATH =
  '<m:r><m:t>A=</m:t></m:r><m:d><m:dPr><m:begChr m:val="("/><m:endChr m:val=")"/></m:dPr>' +
  '<m:e><m:m><m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="2"/><m:mcJc m:val="center"/>' +
  `</m:mcPr></m:mc></m:mcs></m:mPr><m:mr>${cell('a')}${cell('b')}</m:mr>` +
  `<m:mr>${cell('c')}${cell('d')}</m:mr></m:m></m:e></m:d>`;

test('the equation popover edits a matrix with default properties through compact text', async () => {
  const { harness, peers, left, right, id, settle } = await pairOn(
    'equation-matrix-compact',
    smallSource(ISSUE_MATH)
  );
  try {
    const equation = left.surface.equations.equationById(id)!;
    // The popover shows the matrix in compact notation and accepts a change of one cell.
    expect(equation.linear).toBe('A=(■(a&b@c&d))');
    expect(left.surface.equations.can(id, 'replace').ok).toBe(true);
    const nodes = () => peers.alice.room.session.resourceUsage().nodes;
    const before = nodes();
    expect(left.surface.equations.applyEquation(id, 'A=(■(a&b@c&x))')).toBe(true);
    settle();
    // One new text value: the id alignment keeps the rest of the equation.
    expect(nodes() - before).toBe(1);
    expect(cellsOf(right)).toEqual([
      ['a', 'b'],
      ['c', 'x'],
    ]);
    expect(right.surface.equations.equationById(id)!.linear).toBe('A=(■(a&b@c&x))');
    // A ragged matrix is refused, and nothing changes.
    expect(left.surface.equations.applyEquation(id, 'A=(■(a&b@c))')).toBe(false);
    settle();
    left.surface.undo();
    settle();
    expect(cellsOf(left)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
  } finally {
    for (const view of [left, right]) destroy(view);
    harness.cleanup();
  }
}, 20000);

test('a compact edit keeps default matrix markup, so a concurrent cell edit keeps its place', async () => {
  const centered =
    '<m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="2"/><m:mcJc m:val="center"/></m:mcPr>' +
    '</m:mc></m:mcs></m:mPr>';
  const math =
    '<m:d><m:dPr><m:begChr m:val="("/><m:endChr m:val=")"/></m:dPr><m:e><m:m>' +
    centered +
    [
      ['a', 'b'],
      ['c', 'd'],
      ['e', 'f'],
    ]
      .map((row) => `<m:mr>${row.map(cell).join('')}</m:mr>`)
      .join('') +
    '</m:m></m:e></m:d>';
  const { harness, peers, left, right, id, settle } = await pairOn(
    'equation-matrix-compact-concurrent',
    smallSource(math)
  );
  try {
    const read = right.surface.equations.equationById(id)!.expression;
    peers.pause();
    expect(left.surface.equations.applyEquation(id, '(■(P&b@Q&d@e&f))')).toBe(true);
    expect(right.surface.equations.applyEquation(id, withCell(read, 1, 1, 'X'))).toBe(true);
    peers.resume();
    settle();
    expect(cellsOf(left)).toEqual([
      ['P', 'b'],
      ['Q', 'X'],
      ['e', 'f'],
    ]);
    // The default markup of the source stays.
    expect(xml(left)).toContain(centered);
    expect(xml(left)).toContain('<m:begChr m:val="("/>');
  } finally {
    for (const view of [left, right]) destroy(view);
    harness.cleanup();
  }
}, 20000);

test('a concurrent edit in rows that move and change is lost, never moved into another row', async () => {
  const { harness, peers, left, right, id, settle } = await pairOn(
    'equation-matrix-move-change',
    smallSource(
      cells3x2([
        ['a', 'b', 'c'],
        ['d', 'e', 'f'],
        ['g', 'h', 'i'],
      ])
    )
  );
  try {
    const read = left.surface.equations.equationById(id)!.expression;
    const text = (value: string): EquationExpression => ({ kind: 'text', value });
    peers.pause();
    // Rows 0 and 2 swap, and each changes its first cell.
    const moved = withRows(read, (rows) => [
      [text('N0'), rows[2]![1]!, rows[2]![2]!],
      [...rows[1]!],
      [text('N1'), rows[0]![1]!, rows[0]![2]!],
    ]);
    expect(left.surface.equations.applyEquation(id, moved)).toBe(true);
    expect(right.surface.equations.applyEquation(id, withCell(read, 2, 1, 'Y'))).toBe(true);
    peers.resume();
    settle();
    expect(cellsOf(left)).toEqual([
      ['N0', 'h', 'i'],
      ['d', 'e', 'f'],
      ['N1', 'b', 'c'],
    ]);
  } finally {
    for (const view of [left, right]) destroy(view);
    harness.cleanup();
  }
}, 20000);

/** `expression` with the text of one matrix cell changed, keeping that cell's `format`. */
function withFormattedCell(
  expression: EquationExpression,
  row: number,
  column: number,
  value: string
): EquationExpression {
  if (expression.kind !== 'matrix') throw new Error('expected a matrix');
  const rows = expression.rows.map((cells, index) =>
    index === row
      ? cells.map((entry, at) =>
          at === column && entry.kind === 'text' ? { ...entry, value } : entry
        )
      : cells
  ) as EquationExpression[][];
  return { ...expression, rows };
}

test('peers that edit differently formatted cells through expressions keep each run format', async () => {
  // Bold and plain runs share no default, so every text carries a `format` that the
  // write copies from a run of the same format (`m:r`, ECMA-376 Part 1, 22.1.2.87).
  const bold = (text: string) => `<m:e><m:r><w:rPr><w:b/></w:rPr><m:t>${text}</m:t></m:r></m:e>`;
  const math =
    `<m:m><m:mr>${bold('a')}${cell('b')}</m:mr>` + `<m:mr>${cell('c')}${bold('d')}</m:mr></m:m>`;
  const { harness, peers, left, right, id, settle } = await pairOn(
    'equation-matrix-formatted',
    smallSource(math)
  );
  try {
    const read = left.surface.equations.equationById(id)!.expression;
    expect(JSON.stringify(read)).toContain('"bold":true');
    peers.pause();
    expect(left.surface.equations.applyEquation(id, withFormattedCell(read, 0, 0, 'x'))).toBe(true);
    expect(right.surface.equations.applyEquation(id, withFormattedCell(read, 0, 1, 'y'))).toBe(
      true
    );
    peers.resume();
    settle();
    const saved = xml(left);
    expect(saved).toContain('<m:r><w:rPr><w:b/></w:rPr><m:t>x</m:t></m:r>');
    expect(saved).toContain('<m:r><m:t>y</m:t></m:r>');
    expect(cellsOf(left)).toEqual([
      ['x', 'y'],
      ['c', 'd'],
    ]);
    expect(geometry(left)).toEqual(geometry(right));
    // Each peer undoes its own edit; the source cells come back with their formats.
    left.surface.undo();
    right.surface.undo();
    settle();
    expect(cellsOf(right)).toEqual([
      ['a', 'b'],
      ['c', 'd'],
    ]);
    expect(xml(right)).toContain('<m:r><w:rPr><w:b/></w:rPr><m:t>a</m:t></m:r>');
  } finally {
    destroy(left);
    destroy(right);
    harness.cleanup();
  }
}, 20000);
