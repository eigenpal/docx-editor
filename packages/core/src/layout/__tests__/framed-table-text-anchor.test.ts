// Adjacent blocks with identical w:framePr (CT_FramePr, ECMA-376 Part 1 §17.3.1.11) share one
// frame. With w:vAnchor="text" (ST_VAnchor, §17.18.100) the frame stands at the next paragraph
// outside it. Its tables and paragraphs stack there in source order, and the text after the
// frame starts below their combined height.

import { expect, test } from 'bun:test';
import { readOoxmlPart, type OoxmlPart } from '@docx-editor.dev/core/store';
import {
  createFixedMeasurer,
  createLayoutSession,
  layoutSemanticDocument,
} from '../semantic-layout.ts';
import { linesOf } from '../semantic-records.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MODES = [14, 15];
const ROW = 24;

const frameOf = (width = 6000, more = '') =>
  `<w:framePr w:w="${width}" w:wrap="around" w:vAnchor="text" w:hAnchor="margin" w:x="0" w:y="1" ${more}/>`;
const FRAME = frameOf();
/** The authored offset, w:y="1", in points. */
const TOP = 1 / 20;

/** One paragraph with an exact line of `height` points; no text gives an empty line. */
const line = (text: string, height = 12, frame = '', more = '') =>
  `<w:p><w:pPr>${more}${frame}<w:spacing w:before="0" w:after="0" w:line="${height * 20}" w:lineRule="exact"/></w:pPr>` +
  (text ? `<w:r><w:t>${text}</w:t></w:r>` : '') +
  '</w:p>';
const table = (text = 'Table', frame = FRAME, rows = 1, width = 6000) =>
  `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:tblLayout w:type="fixed"/><w:tblCellMar>` +
  '<w:left w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr>' +
  `<w:tblGrid><w:gridCol w:w="${width}"/></w:tblGrid>` +
  Array.from(
    { length: rows },
    (_, row) =>
      `<w:tr><w:trPr><w:trHeight w:val="${ROW * 20}" w:hRule="exact"/></w:trPr><w:tc><w:tcPr>` +
      `<w:tcW w:w="${width}" w:type="dxa"/></w:tcPr>${line(row ? `${text}${row}` : text, 12, frame)}</w:tc></w:tr>`
  ).join('') +
  '</w:tbl>';

let revision = 0;
function load(body: string): OoxmlPart {
  const result = readOoxmlPart(`<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`, {
    name: '/word/document.xml',
    contentType: 'app/xml',
  });
  if (!result.ok) throw new Error(result.reason);
  return result.part;
}

function layout(
  body: string,
  mode = 15,
  height = 400,
  session?: ReturnType<typeof createLayoutSession>
) {
  return layoutSemanticDocument(load(body), ++revision, {
    measurer: createFixedMeasurer(6, 12),
    compatibilityMode: mode,
    geometry: { width: 300, height, margin: { top: 0, bottom: 0, left: 0, right: 0 } },
    ...(session ? { session } : {}),
  });
}

/** `text` to `[page, top]`, for every line with text. */
function tops(result: ReturnType<typeof layout>): Record<string, [number, number]> {
  const found: Record<string, [number, number]> = {};
  result.pages.forEach((page, index) => {
    for (const { spans, box } of linesOf({ ...result, pages: [page] })) {
      const text = spans.map((span) => span.text).join('');
      if (text) found[text] ??= [index, Math.round(box.y * 100) / 100];
    }
  });
  return found;
}

const place = (body: string, mode?: number, height?: number) => tops(layout(body, mode, height));

for (const mode of MODES) {
  test(`mode ${mode}: following text starts below the table and each empty frame line`, () => {
    for (const blanks of [[], [14], [10], [36], [14, 14]]) {
      const body =
        line('Lead') +
        table() +
        blanks.map((height) => line('', height, FRAME)).join('') +
        line('After') +
        line('Next');
      const total = ROW + blanks.reduce((sum, height) => sum + height, 0);
      expect(place(body, mode)).toEqual({
        Lead: [0, 0],
        Table: [0, 12 + TOP],
        After: [0, 12 + TOP + total],
        Next: [0, 24 + TOP + total],
      });
    }
  });

  test(`mode ${mode}: text before and after the table keeps source order`, () => {
    const head = line('Head', 14, FRAME);
    const tail = line('Tail', 14, FRAME);
    expect(place(line('Lead') + table() + tail + line('After'), mode)).toEqual({
      Lead: [0, 0],
      Table: [0, 12.05],
      Tail: [0, 36.05],
      After: [0, 50.05],
    });
    expect(place(line('Lead') + head + table() + line('After'), mode)).toEqual({
      Lead: [0, 0],
      Head: [0, 12.05],
      Table: [0, 26.05],
      After: [0, 50.05],
    });
    expect(
      place(line('Lead') + head + table() + line('', 14, FRAME) + line('After'), mode)
    ).toEqual({ Lead: [0, 0], Head: [0, 12.05], Table: [0, 26.05], After: [0, 64.05] });
  });
}

const TAIL = line('Tail', 14, FRAME);
const HEAD = line('Head', 14, FRAME);

test('two tables and a paragraph of one frame stack in source order', () => {
  expect(place(line('Lead') + table('One') + TAIL + table('Two') + line('After'))).toEqual({
    Lead: [0, 0],
    One: [0, 12.05],
    Tail: [0, 36.05],
    Two: [0, 50.05],
    After: [0, 74.05],
  });
  expect(place(line('Lead') + table('One') + table('Two') + TAIL + line('After'))).toEqual({
    Lead: [0, 0],
    One: [0, 12.05],
    Two: [0, 36.05],
    Tail: [0, 60.05],
    After: [0, 74.05],
  });
});

test('a paragraph outside the frame keeps its own place', () => {
  const other = FRAME.replace('w:x="0"', 'w:x="60"');
  expect(place(line('Lead') + table() + line('', 14, other) + line('After')).After).toEqual([
    0, 36.05,
  ]);
  expect(place(line('Lead') + table() + line('', 14) + line('After')).After).toEqual([0, 50.05]);
});

test('a table with its own position does not join the frame', () => {
  const own = table().replace(
    '<w:tblPr>',
    '<w:tblPr><w:tblpPr w:horzAnchor="margin" w:vertAnchor="text" w:tblpX="1" w:tblpY="1"/>'
  );
  expect(place(line('Lead') + own + line('', 14, FRAME) + line('After')).After).toEqual([0, 36.05]);
});

test('text beside a narrow frame does not move', () => {
  const narrow = frameOf(2400);
  const body =
    line('Lead') +
    table('Table', narrow, 1, 2400) +
    line('Tail', 14, narrow) +
    line('After') +
    line('Next');
  expect(place(body)).toEqual({
    Lead: [0, 0],
    Table: [0, 12.05],
    Tail: [0, 36.05],
    After: [0, 12],
    Next: [0, 24],
  });
});

test('the height rule covers the table and the paragraphs together', () => {
  // The content is 38 points high. ST_HeightRule, §17.18.37.
  for (const [rule, height, reserved] of [
    ['exact', 30, 30],
    ['exact', 60, 60],
    ['atLeast', 30, 38],
    ['atLeast', 60, 60],
  ] as const) {
    const frame = frameOf(6000, `w:hRule="${rule}" w:h="${height * 20}"`);
    const found = place(
      line('Lead') + table('Table', frame) + line('Tail', 14, frame) + line('After')
    );
    expect(found.Tail).toEqual([0, 36.05]);
    expect(found.After).toEqual([0, 12.05 + reserved]);
  }
});

test('the frame stays on one page, with or without the text after it', () => {
  // The lead is 24 points high and the frame 38.
  const after = (more = '') => line('After', 12, '', more);
  for (const body of [table() + TAIL, HEAD + table()]) {
    const name = body.includes('Head') ? 'Head' : 'Tail';
    const at = (height: number, more?: string) => {
      const found = place(line('Lead', 24) + body + after(more), 15, height);
      return [found.Table![0], found[name]![0], found.After![0]];
    };
    expect(at(75)).toEqual([0, 0, 0]);
    // The frame fits, and only the next text moves.
    expect(at(63)).toEqual([0, 0, 1]);
    // The table alone fits, but the frame does not.
    expect(at(60)).toEqual([1, 1, 1]);
    // The frame fills the second page.
    expect(at(48)).toEqual([1, 1, 2]);
    expect(at(75, '<w:pageBreakBefore/>')).toEqual([0, 0, 1]);
    expect(at(60, '<w:pageBreakBefore/>')).toEqual([1, 1, 1]);
  }
});

test('a frame that no page holds keeps all its text on the pages', () => {
  for (const width of [6000, 2400]) {
    const frame = frameOf(width);
    const height = 36;
    const result = layout(
      line('Lead', 24) + table('Table', frame, 1, width) + line('Tail', 14, frame) + line('After'),
      15,
      height
    );
    const found = tops(result);
    expect(Object.keys(found).sort()).toEqual(['After', 'Lead', 'Table', 'Tail']);
    for (const [, top] of Object.values(found)) expect(top + 12).toBeLessThanOrEqual(height + 1);
  }
});

test('a table that breaks across pages keeps its rows', () => {
  const found = place(line('Lead', 24) + table('Row', FRAME, 4) + TAIL + line('After'), 15, 100);
  expect(found.Row).toEqual([0, 24.05]);
  expect(found.Row1).toEqual([0, 48.05]);
  expect(found.Row2).toEqual([0, 72.05]);
  expect(found.Row3).toEqual([1, 0]);
  expect(found.Tail![0]).toBe(1);
  expect(found.After![1]).toBeGreaterThan(found.Tail![1]);
});

test('an incremental pass gives the same pages as a fresh one', () => {
  const body = ([lead, cell, tail, after]: readonly string[]) =>
    line(lead!, 24) +
    line('Head', 10, FRAME) +
    table(cell) +
    line(tail!, 14, FRAME) +
    line(after!) +
    line('Next');
  const edits = [
    ['Lead', 'Table', '', 'After'],
    ['Lead', 'Table', 'Tail', 'After'],
    ['Lead', 'Table', 'Tail', 'Afters'],
    ['Lead', 'Tables', '', 'Afters'],
    ['Leads', 'Tables', '', 'Afters'],
    ['Lead', 'Table', '', 'After'],
  ];
  const boxes = (result: ReturnType<typeof layout>) =>
    result.pages.map((page) => page.fragments.map((block) => [block.id, block.box]));
  for (const height of [60, 74, 84, 100]) {
    const session = createLayoutSession();
    for (const edit of edits)
      expect(boxes(layout(body(edit), 15, height, session))).toEqual(
        boxes(layout(body(edit), 15, height))
      );
  }
});
