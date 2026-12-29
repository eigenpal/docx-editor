// Since compatibility mode 15, the w:topFromText (ST_TwipsMeasure, ECMA-376 Part 1 §22.9.2.14) of
// a text-anchored body table (w:tblpPr, CT_TblPPr, §17.4.57) that leaves no passage moves the
// earlier lines it covers below the table, as a negative w:tblpY does. The table keeps its place.
// The positions are measured with 12.65pt middle lines and a 90pt table, from the body top.

import { expect, test } from 'bun:test';
import { readOoxmlPart } from '../../store/package/ooxml-tree.ts';
import { createLayoutSession } from '../layout-session.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import type { SemanticLayout } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** `w:spacing` in twips: before, after and an exact line. */
type Spacing = readonly [before: number, after: number, line: number];
const p = (content: string, [before, after, line]: Spacing = [0, 0, 240]) =>
  `<w:p><w:pPr><w:spacing w:before="${before}" w:after="${after}" w:line="${line}" ` +
  `w:lineRule="exact"/></w:pPr>${content && `<w:r>${content}</w:r>`}</w:p>`;
const text = (value: string) => `<w:t>${value}</w:t>`;

interface Float {
  readonly top?: number;
  readonly bottom?: number;
  readonly y?: number;
  readonly width?: number;
  readonly vertical?: string;
}
const table = ({ top = 180, bottom = 180, y = 0, width = 9480, vertical = 'text' }: Float = {}) =>
  `<w:tbl><w:tblPr><w:tblpPr w:leftFromText="180" w:rightFromText="180" w:topFromText="${top}" ` +
  `w:bottomFromText="${bottom}" w:vertAnchor="${vertical}" w:horzAnchor="margin" w:tblpX="0" ` +
  `w:tblpY="${y}"/><w:tblW w:w="${width}" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>` +
  `<w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid><w:tr><w:trPr><w:trHeight w:val="1800" ` +
  `w:hRule="exact"/></w:trPr><w:tc>${p(text('c'))}</w:tc></w:tr></w:tbl>`;

const MIDDLE: Spacing = [120, 120, 253];
const over = p(text('S0'), [0, 120, 320]);
const blank = p('', MIDDLE);
const next = p(text('S1'), [240, 0, 240]);

const documentOf = (body: string) => {
  const read = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!read.ok) throw new Error(read.reason);
  return read.part;
};

/** Every block as `name@top`, by page: `T` is a table, `¶` a line without text. */
function placed(layout: SemanticLayout): string[] {
  return layout.pages.map((page) =>
    page.fragments
      .map((fragment) => {
        if (fragment.kind === 'table') return `T@${fragment.box.y.toFixed(2)}`;
        const line = fragment.lines[0]!;
        const name = line.spans.map((span) => span.text.trim()).join('') || '¶';
        return `${name}@${line.box.y.toFixed(2)}`;
      })
      .join(' ')
  );
}
const lay = (body: string, compatibilityMode: number | 'undeclared' = 15) =>
  placed(
    layoutSemanticDocument(documentOf(body), 0, {
      measurer: createFixedMeasurer(),
      ...(compatibilityMode === 'undeclared' ? {} : { compatibilityMode }),
    })
  );

const MOVED = ['S0@0.00 ¶@139.65 T@40.65 S1@170.30'];
const STAYS = ['S0@0.00 ¶@22.00 T@40.65 S1@151.65'];

test('the space above a full-width table moves the blank line it covers', () => {
  expect(lay(over + blank + table() + next)).toEqual(MOVED);
  // The size of the gap does not matter once it reaches the line.
  for (const top of [125, 260, 360])
    expect(lay(over + blank + table({ top }) + next)).toEqual(MOVED);
});

test('a line with text or only a tab moves too, and the table keeps its place', () => {
  const lined = (content: string) => lay(over + p(content, MIDDLE) + table() + next);
  expect(lined(text('X0'))).toEqual(['S0@0.00 X0@139.65 T@40.65 S1@170.30']);
  expect(lined('<w:tab/>')).toEqual(MOVED);
});

test('a gap that only touches the line moves nothing', () => {
  for (const top of [0, 20, 100, 120])
    expect(lay(over + blank + table({ top }) + next)).toEqual(STAYS);
  // An offset of 3pt leaves 6pt of the 9pt gap above the anchor.
  expect(lay(over + blank + table({ y: 60 }) + next)).toEqual([
    'S0@0.00 ¶@22.00 T@43.65 S1@154.65',
  ]);
});

test('the space below the table and the space after the line set where the text goes on', () => {
  expect(lay(over + blank + table({ bottom: 0 }) + next)).toEqual([
    'S0@0.00 ¶@130.65 T@40.65 S1@161.30',
  ]);
  expect(lay(over + p('', [120, 0, 253]) + table() + next)).toEqual([
    'S0@0.00 ¶@133.65 T@34.65 S1@158.30',
  ]);
});

test('the moved line keeps the space before that the paragraph above does not cover', () => {
  // S0 has no space after, so the 6pt before the blank line counts below the table.
  expect(lay(p(text('S0'), [0, 0, 320]) + blank + table() + next)).toEqual([
    'S0@0.00 ¶@145.65 T@40.65 S1@176.30',
  ]);
});

test('only the lines the gap covers move', () => {
  expect(lay(over + blank + blank + table() + next)).toEqual([
    'S0@0.00 ¶@22.00 ¶@158.30 T@59.30 S1@188.95',
  ]);
});

test('earlier modes keep the lines above the table', () => {
  for (const mode of ['undeclared', 11, 12, 14] as const)
    expect(lay(over + blank + table() + next, mode)).toEqual(STAYS);
});

test('a table with a passage beside it and an ordinary table above keep their rules', () => {
  const narrow = over + p(text('X0'), MIDDLE) + table({ width: 5740 }) + next;
  expect(lay(narrow)).toEqual(lay(narrow, 14));
  // An ordinary table does not move, so the floating table clears it by its distance.
  const ordinary = over + table().replace(/<w:tblpPr[^>]*>/, '') + table() + next;
  expect(lay(ordinary)).toEqual(['S0@0.00 T@22.00 T@121.00 S1@232.00']);
});

test('page- and margin-anchored tables keep their authored place', () => {
  for (const [vertical, top] of [
    ['page', 27.95],
    ['margin', 99.95],
  ] as const) {
    const placement = lay(over + blank + table({ vertical, y: 2000 }) + next)[0]!;
    expect(placement).toContain(`T@${top}`);
    expect(placement).toStartWith('S0@0.00');
  }
});

test('near the page bottom every line is placed once and an edit lays out as a cold open', () => {
  const lines = (count: number) =>
    Array.from({ length: count }, (_, i) => p(text(`L${i}`))).join('');
  const body = (count: number) => lines(count) + over + blank + table() + next;
  const names = (pages: readonly string[]) =>
    pages
      .join(' ')
      .split(' ')
      .map((entry) => entry.split('@')[0]);
  for (let count = 38; count <= 54; count += 1) {
    const session = createLayoutSession();
    const options = { measurer: createFixedMeasurer(), session, compatibilityMode: 15 };
    layoutSemanticDocument(documentOf(body(count)), 0, options);
    const edited = p(text('Z')) + body(count);
    const warm = placed(layoutSemanticDocument(documentOf(edited), 1, options));
    const cold = lay(edited);
    expect(warm).toEqual(cold);
    expect(names(cold)).toEqual([
      'Z',
      ...Array.from({ length: count }, (_, i) => `L${i}`),
      'S0',
      '¶',
      'T',
      'S1',
    ]);
  }
});
