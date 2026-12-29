/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { expect, test } from 'bun:test';
import { COMPAT_SETTING_URI } from '../../core/src/layout/compatibility/compatibility-profile.ts';
import { exportPdf } from '../src/index.ts';
import { docx } from './fixture.ts';
import { baselineYPositions, glyphPositions } from './glyph-positions.ts';
import { paragraphGridOffsetX } from '../src/paragraph-grid-origin.ts';

const GRID = 0.24;
// 1276 twips is 63.8pt, which is not a whole device unit. The paragraph's left edge
// rounds to the grid before any glyph advances.
const SECTION =
  '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1276" w:bottom="1440" w:left="1276" w:header="720" w:footer="720" w:gutter="0"/>' +
  '</w:sectPr>';
const onGrid = (value: number): boolean => Math.abs(value / GRID - Math.round(value / GRID)) < 1e-6;

test('a left-aligned paragraph starts on the device grid', async () => {
  const result = await exportPdf(
    docx(`<w:p><w:r><w:t xml:space="preserve">Origin</w:t></w:r></w:p>${SECTION}`),
    { useSystemFonts: false }
  );
  expect(result.diagnostics).toEqual([]);
  const xs = await glyphPositions(result.bytes);
  expect(xs.length).toBeGreaterThan(0);
  expect(onGrid(xs[0]!)).toBe(true);
});

function numbered(body: string, suffix: 'space' | 'tab'): Uint8Array {
  const paragraph =
    '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' +
    '<w:ind w:left="0" w:firstLine="0"/></w:pPr>' +
    body +
    '</w:p>';
  const content =
    suffix === 'space'
      ? paragraph
      : '<w:tbl><w:tblPr><w:tblW w:w="6300" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
        '<w:tblCellMar><w:left w:type="dxa" w:w="60"/><w:right w:type="dxa" w:w="60"/></w:tblCellMar></w:tblPr>' +
        '<w:tblGrid><w:gridCol w:w="780"/><w:gridCol w:w="5520"/></w:tblGrid>' +
        '<w:tr><w:tc><w:tcPr><w:tcW w:w="780" w:type="dxa"/></w:tcPr>' +
        paragraph +
        '</w:tc><w:tc><w:tcPr><w:tcW w:w="5520" w:type="dxa"/></w:tcPr><w:p/></w:tc></w:tr></w:tbl>';
  return docx(content + SECTION, {
    'word/_rels/document.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rN" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
    'word/numbering.xml':
      '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/>' +
      `<w:suff w:val="${suffix}"/><w:lvlText w:val="%1."/><w:lvlJc w:val="left"/>` +
      '<w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>' +
      '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
  });
}

test.each([
  ['an empty numbered cell', 'tab', '', 66.72],
  ['a tab before the cell text', 'tab', '<w:r><w:t>X</w:t></w:r>', 66.72],
  ['a space before the paragraph text', 'space', '<w:r><w:t>X</w:t></w:r>', 63.84],
] as const)(
  'the list number keeps its own grid origin with %s',
  async (_title, suffix, text, x) => {
    const result = await exportPdf(numbered(text, suffix), { useSystemFonts: false });
    const positions = await glyphPositions(result.bytes, true);
    expect(positions.length).toBeGreaterThanOrEqual(2);
    expect(positions[0]!).toBeCloseTo(x, 3);
  }
);

test('body text keeps the authored indent from the rounded margin', async () => {
  const section = SECTION.replace('w:left="1276"', 'w:left="1280"');
  const line = (indent: string, alignment: string) =>
    `<w:p><w:pPr><w:ind ${indent}/><w:jc w:val="${alignment}"/></w:pPr>` +
    '<w:r><w:t>A</w:t><w:br/><w:t>B</w:t></w:r></w:p>';
  const body =
    line('w:left="160"', 'both') +
    line('w:firstLine="160"', 'left') +
    line('w:left="-100"', 'left');
  const result = await exportPdf(docx(body + section), { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  // The 64 pt margin rounds to 64.08. The indent stays at 8 or -5 pt.
  const xs = await glyphPositions(result.bytes);
  expect(xs.map((x) => Number(x.toFixed(4)))).toEqual([72.08, 72.08, 72.08, 64.08, 59.08, 59.08]);
});

test('the left indent moves the center by half its width and leaves the right edge fixed', async () => {
  const paragraph = (alignment: string, left: number) =>
    `<w:p><w:pPr><w:ind w:left="${left}"/><w:jc w:val="${alignment}"/></w:pPr>` +
    '<w:r><w:t>A</w:t></w:r></w:p>';
  const body =
    paragraph('center', 0) +
    paragraph('center', 103) +
    paragraph('right', 0) +
    paragraph('right', 103);
  const pdf = await exportPdf(docx(body + SECTION), { useSystemFonts: false });
  const xs = await glyphPositions(pdf.bytes);
  expect(xs).toHaveLength(4);
  expect(xs[1]! - xs[0]!).toBeCloseTo(103 / 40, 4);
  expect(xs[3]).toBeCloseTo(xs[2]!, 4);
});

test('headers and footers apply the same exact indent after rounding the page margin', async () => {
  const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const paragraph = '<w:p><w:pPr><w:ind w:left="103"/></w:pPr><w:r><w:t>A</w:t></w:r></w:p>';
  const section = SECTION.replace(
    '<w:sectPr>',
    '<w:sectPr><w:headerReference w:type="default" r:id="h"/><w:footerReference w:type="default" r:id="f"/>'
  );
  const input = docx('<w:p/>' + section, {
    'word/header1.xml': `<w:hdr xmlns:w="${w}">${paragraph}</w:hdr>`,
    'word/footer1.xml': `<w:ftr xmlns:w="${w}">${paragraph}</w:ftr>`,
    'word/_rels/document.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      `<Relationship Id="h" Type="${rel}/header" Target="header1.xml"/>` +
      `<Relationship Id="f" Type="${rel}/footer" Target="footer1.xml"/></Relationships>`,
  });
  const pdf = await exportPdf(input, { useSystemFonts: false });
  const xs = await glyphPositions(pdf.bytes);
  expect(xs).toHaveLength(2);
  for (const x of xs) expect(x).toBeCloseTo(63.84 + 103 / 20, 4);
});

function cell(text: string, properties = '', indent = '', width = 2880): string {
  const paragraph = indent ? `<w:pPr><w:ind ${indent}/></w:pPr>` : '';
  return (
    `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/>${properties}</w:tcPr>` +
    `<w:p>${paragraph}<w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`
  );
}

function cellTable(cells: string | string[], borders = ''): string {
  const rows = typeof cells === 'string' ? [cells] : cells;
  return (
    '<w:tbl><w:tblPr><w:tblW w:w="5760" w:type="dxa"/><w:tblLayout w:type="fixed"/>' +
    borders +
    '<w:tblCellMar><w:left w:type="dxa" w:w="108"/></w:tblCellMar></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="2880"/><w:gridCol w:w="2880"/></w:tblGrid>' +
    rows.map((row) => `<w:tr>${row}</w:tr>`).join('') +
    '</w:tbl>'
  );
}

async function cellPositions(cells: string, margin = 720): Promise<number[]> {
  const section = SECTION.replace('w:left="1276"', `w:left="${margin}"`);
  const result = await exportPdf(docx(cellTable(cells) + section), { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  return glyphPositions(result.bytes);
}

test('left and first-line indents keep their distance from the rounded cell margin', async () => {
  const cells = cell('A', '', 'w:left="160"') + cell('B', '', 'w:firstLine="160"');
  const xs = await cellPositions(cells);
  expect(xs[0]).toBeCloseTo(41.28 + 8, 4);
  expect(xs[1]).toBeCloseTo(185.28 + 8, 4);
  const shifted = await cellPositions(cells, 721);
  expect(shifted[0]).toBeCloseTo(41.52 + 8, 4);
  expect(shifted[1]).toBeCloseTo(185.52 + 8, 4);
});

test('a hanging indent can start before the rounded cell margin', async () => {
  const xs = await cellPositions(cell('A', '', 'w:left="120" w:hanging="220"') + cell('B'));
  expect(xs[0]).toBeCloseTo(41.28 - 5, 4);
  expect(xs[1]).toBeCloseTo(185.28, 4);
});

test('fractional half units in adjacent cells round toward the cell edge', async () => {
  const xs = await cellPositions(cell('AB') + cell('C'));
  expect(xs).toHaveLength(3);
  // The margins start at 36 and 180 pt. Both insets are 22.5 device units.
  expect(xs[0]).toBeCloseTo(41.28, 4);
  expect(xs[2]).toBeCloseTo(185.28, 4);
  const shifted = await cellPositions(cell('AB') + cell('C'), 721);
  expect(shifted[0]).toBeCloseTo(41.52, 4);
  expect(shifted[1]! - shifted[0]!).toBeCloseTo(xs[1]! - xs[0]!, 4);
});

async function tableGlyphs(
  table: string,
  section = SECTION.replace('w:left="1276"', 'w:left="720"')
): Promise<number[]> {
  const source = docx(table + section, {
    'word/settings.xml':
      '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      `<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="${COMPAT_SETTING_URI}" w:val="15"/></w:compat></w:settings>`,
    'word/_rels/document.xml.rels':
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/></Relationships>',
  });
  const result = await exportPdf(source, { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  return glyphPositions(result.bytes);
}

test('equal half-unit remainders can round in opposite directions on one grid', async () => {
  const margin = '<w:tcMar><w:left w:type="dxa" w:w="132"/></w:tcMar>';
  const xs = await cellPositions(cell('A', margin) + cell('B'));
  // 36 + 6.6 and 180 + 5.4 both fall halfway between device units.
  expect(xs[0]).toBeCloseTo(42.72, 4);
  expect(xs[1]).toBeCloseTo(185.28, 4);
});

test('a shared edge keeps the page margin, alignment, and cell inset separate at a tie', async () => {
  const section = SECTION.replace('12240', '11906').replaceAll('1276', '1134');
  for (const alignment of ['center', 'right']) {
    // Both tables start 356 twips into a 9638 twip column.
    const width = alignment === 'center' ? 8926 : 9282;
    const first = 3119;
    const second = width - first;
    const table =
      `<w:tbl><w:tblPr><w:tblW w:w="${width}" w:type="dxa"/><w:jc w:val="${alignment}"/>` +
      '<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:type="dxa" w:w="107"/>' +
      '</w:tblCellMar></w:tblPr>' +
      `<w:tblGrid><w:gridCol w:w="${first}"/><w:gridCol w:w="${second}"/></w:tblGrid><w:tr>` +
      cell('A', '', '', first) +
      cell('B', '', '', second) +
      '</w:tr></w:tbl>';
    const xs = await tableGlyphs(table, section);
    expect(xs[1]).toBeCloseTo(235.68, 4);
  }
});

test('the first cell rounds a half-twip side rule before the device grid', async () => {
  const borders =
    '<w:tblBorders><w:left w:val="single" w:sz="2"/><w:right w:val="single" w:sz="2"/><w:insideV w:val="single" w:sz="2"/></w:tblBorders>';
  const inset = '<w:tcMar><w:left w:type="dxa" w:w="57"/></w:tcMar>';
  const table = cellTable(cell('A', inset) + cell('B', inset), borders);
  const xs = await tableGlyphs(table);
  // The half stroke and inset put the first margin at 38.975 pt.
  // It rounds to 39 pt, then to the next device unit.
  expect(xs[0]).toBeCloseTo(39.12, 4);
  expect(xs[1]).toBeCloseTo(182.88, 4);
});

// w:sz (ST_EighthPointMeasure, ECMA-376 Part 1 §17.18.23) on w:tcBorders sides
// (CT_Border, §17.3.4). A rule that takes no width leaves the text where no rule does.
test.each([' w:sz="0"', ''])('a zero-width rule (%p) keeps the cell margin', async (size) => {
  const side = (name: string) => `<w:${name} w:val="single"${size}/>`;
  const rules = `<w:tcBorders>${side('left')}${side('right')}</w:tcBorders>`;
  const plain = await cellPositions(cell('A') + cell('B'));
  const ruled = await cellPositions(cell('A', rules) + cell('B', rules));
  // The first margin is a device tie, where a half-twip stroke would round forward.
  expect(plain[0]).toBeCloseTo(41.28, 4);
  expect(ruled).toEqual(plain);
});

test('a wider opening stroke sets the first-column margin for following rows', async () => {
  const positions = (opening: number, inset: number) => {
    const properties = (size: number) =>
      `<w:tcBorders><w:left w:val="single" w:sz="${size}"/></w:tcBorders>` +
      `<w:tcMar><w:left w:type="dxa" w:w="${inset}"/></w:tcMar>`;
    const first = cell('A', properties(opening)) + cell('B');
    const next = cell('C', properties(4)) + cell('D');
    return tableGlyphs(cellTable([first, next]));
  };
  // The grid starts 1.125 pt inside a 36 pt margin, with a 4.5 pt inset.
  const thick = await positions(18, 90);
  const thin = await positions(2, 57);
  expect(thick[0]).toBeCloseTo(41.76, 4);
  expect(thick[2]).toBeCloseTo(thick[0]!, 4);
  expect(thick[3]).toBeCloseTo(thick[1]!, 4);
  expect(thin[2]).toBeCloseTo(38.88, 4);
});

test('whole-point ties and cell boundaries between twips retain ordinary rounding', async () => {
  const whole = await cellPositions(cell('A') + cell('B'), 432);
  expect(whole[0]).toBeCloseTo(27.12, 4);
  const rule = (side: string, size: number) =>
    `<w:tcBorders><w:${side} w:val="single" w:sz="${size}"/></w:tcBorders>`;
  const narrow = await cellPositions(cell('A', rule('right', 6)) + cell('B'));
  expect(narrow[0]).toBeCloseTo(41.28, 4);
  expect(narrow[1]).toBeCloseTo(185.52, 4);
  const regular = await cellPositions(cell('A') + cell('B', rule('left', 4)));
  expect(regular[1]).toBeCloseTo(185.28, 4);
});

test('body text at the same fractional position still rounds forward', async () => {
  const section = SECTION.replace('w:left="1276"', 'w:left="828"');
  const result = await exportPdf(docx(`<w:p><w:r><w:t>A</w:t></w:r></w:p>${section}`), {
    useSystemFonts: false,
  });
  expect((await glyphPositions(result.bytes))[0]).toBeCloseTo(41.52, 4);
});

test('a cell margin that starts off the grid keeps ordinary rounding', async () => {
  const margin = '<w:tcMar><w:left w:type="dxa" w:w="107"/></w:tcMar>';
  // The extra twip before the table cancels the missing twip inside each cell.
  const xs = await cellPositions(cell('A', margin) + cell('B', margin), 721);
  expect(xs[0]).toBeCloseTo(41.52, 4);
  expect(xs[1]).toBeCloseTo(185.52, 4);
});

test('a centered paragraph is not itself rounded onto the grid', async () => {
  const centered =
    '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">Centered</w:t></w:r></w:p>';
  const left = '<w:p><w:r><w:t xml:space="preserve">Centered</w:t></w:r></w:p>';
  const run = async (body: string): Promise<number> => {
    const result = await exportPdf(docx(`${body}${SECTION}`), { useSystemFonts: false });
    expect(result.diagnostics).toEqual([]);
    const xs = await glyphPositions(result.bytes);
    expect(xs.length).toBeGreaterThan(0);
    return xs[0]!;
  };
  const centeredX = await run(centered);
  const leftX = await run(left);
  // The edge is rounded once, so the left-aligned start lands on the grid and the centered
  // start, measured from that same rounded edge, does not.
  expect(onGrid(leftX)).toBe(true);
  expect(onGrid(centeredX)).toBe(false);
  expect(centeredX).toBeGreaterThan(leftX);
});

test('a justified right-to-left line snaps from its text, not its hanging space', () => {
  const shaping = { script: 'Arab', direction: 'rtl', level: 1, baseLevel: 1 } as const;
  const span = (text: string, x: number, width: number, style: object = { shaping }) => ({
    text,
    box: { x, y: 0, width, height: 12 },
    style,
  });
  // The text starts at 63.8pt, off the grid; the line-end space hangs 3.18pt left of it.
  const rtl = [span('word ', 100, 27.8), span('word', 63.8, 36.2), span(' ', 60.62, 3.18)];
  const visit = (spans: readonly object[], contentX: number) =>
    ({
      paragraph: { alignment: 'both', box: { x: 63.8 } },
      storyOrigin: { x: 0, y: 0 },
      line: { contentX, spans },
    }) as unknown as Parameters<typeof paragraphGridOffsetX>[0];
  const snap = (origin: number) => Math.round(origin / GRID) * GRID - origin;
  expect(paragraphGridOffsetX(visit(rtl, 60.62))).toBeCloseTo(snap(63.8), 9);
  expect(onGrid(63.8 + paragraphGridOffsetX(visit(rtl, 60.62)))).toBe(true);
  // A line without a hanging space, and a left-to-right line, snap from `contentX`.
  expect(paragraphGridOffsetX(visit(rtl.slice(0, 2), 63.8))).toBeCloseTo(snap(63.8), 9);
  const ltr = [span('word ', 60.62, 30, {}), span(' ', 90.62, 3, {})];
  expect(paragraphGridOffsetX(visit(ltr, 60.62))).toBeCloseTo(snap(60.62), 9);
});

test('painting a justified line reads its direction once per line, including after reflow', () => {
  let reads = 0;
  const style = {
    get shaping() {
      reads++;
      return undefined;
    },
  };
  const spans = Array.from({ length: 64 }, (_, i) => ({ style, box: { x: 63.8 + i }, text: 'a' }));
  const visit = {
    paragraph: { alignment: 'both', box: { x: 63.8 } },
    storyOrigin: { x: 0, y: 0 },
    line: { contentX: 63.8, spans },
  } as unknown as Parameters<typeof paragraphGridOffsetX>[0];
  const snap = (x: number) => Math.round(x / GRID) * GRID - x;
  for (const span of visit.line.spans)
    expect(paragraphGridOffsetX({ ...visit, span })).toBeCloseTo(snap(63.8), 9);
  expect(reads).toBeLessThanOrEqual(spans.length);

  const reflowed = { ...visit.line, spans: visit.line.spans.slice(1) };
  expect(paragraphGridOffsetX({ ...visit, line: reflowed })).toBeCloseTo(snap(64.8), 9);
});

async function positionedCell(offsets: string, tablePosition = '') {
  const pos = '<w:framePr w:hAnchor="page" w:vAnchor="page" ' + offsets + '/>';
  const cells = (cell('A') + cell('B')).replaceAll('<w:p>', '<w:p><w:pPr>' + pos + '</w:pPr>');
  const body = cellTable(cells, tablePosition) + '<w:p/>' + SECTION;
  const result = await exportPdf(docx(body), { useSystemFonts: false });
  expect(result.diagnostics).toEqual([]);
  return {
    xs: await glyphPositions(result.bytes.slice()),
    ys: await baselineYPositions(result.bytes),
  };
}

test('a shared frame rounds positive text offsets from one twip and keeps the cell inset', async () => {
  // The text starts at (1443 - 1 + 108) twips. The vertical offset has no cell inset.
  const { xs, ys } = await positionedCell('w:x="1443" w:y="1443"');
  expect(xs).toHaveLength(2);
  expect(xs[0]).toBeCloseTo(77.52, 4);
  expect(xs[1]).toBeCloseTo(221.52, 4);
  expect(ys).toHaveLength(2);
  for (const y of ys) expect(y).toBeCloseTo(708.48, 4);
});

test('a device tie in a table uses the frame offset before the cell inset', async () => {
  const { xs } = await positionedCell('w:x="1441" w:y="1443"');
  expect(xs).toHaveLength(2);
  expect(xs[0]).toBeCloseTo(77.28, 4);
  expect(xs[1]).toBeCloseTo(221.28, 4);
});

test('direct table positioning takes precedence over cell frames', async () => {
  const { xs, ys } = await positionedCell(
    'w:x="1443" w:y="1443"',
    '<w:tblpPr w:horzAnchor="page" w:vertAnchor="page" w:tblpX="1444" w:tblpY="1444"/>'
  );
  expect(xs[0]).toBeCloseTo(72.24, 4);
  expect(ys[0]).toBeCloseTo(708.24, 4);
});

test('a numeric table offset rounds separately from a leading cell margin', async () => {
  const position =
    '<w:tblpPr w:horzAnchor="page" w:vertAnchor="page" w:tblpX="1573" w:tblpY="1444"/>';
  // The legacy table places the first content edge at 78.6 pt.
  const { xs } = await positionedCell('w:x="1443" w:y="1443"', position);
  expect(xs[0]).toBeCloseTo(78.72, 4);
  expect(xs[1]).toBeCloseTo(222.72, 4);
  // In mode 15 the table edge moves to the anchor. The cell margin follows.
  const cells = cell('A') + cell('B');
  const modern = await tableGlyphs(cellTable(cells, position.replace('1573', '1441')) + '<w:p/>');
  expect(modern[0]).toBeCloseTo(77.28, 4);
  expect(modern[1]).toBeCloseTo(221.28, 4);
});

test('a frame alignment ignores the offset on the same axis', async () => {
  const align = 'w:xAlign="center" w:yAlign="center"';
  expect(await positionedCell(align + ' w:x="1443" w:y="1443"')).toEqual(
    await positionedCell(align)
  );
});

test('a half-unit tie in an anchored text box favors the nearest whole point', () => {
  const placed = (x: number, kind = 'anchoredDrawing') => {
    const visit = {
      paragraph: { alignment: 'center', box: { x } },
      storyOrigin: { x: 0, y: 0 },
      textboxDepth: 1,
      textboxOwner: { kind },
    } as unknown as Parameters<typeof paragraphGridOffsetX>[0];
    return x + paragraphGridOffsetX(visit);
  };
  expect(placed(70.2)).toBeCloseTo(70.08, 9);
  expect(placed(71.4)).toBeCloseTo(71.28, 9);
  expect(placed(73.8)).toBeCloseTo(73.92, 9);
  expect(placed(75)).toBeCloseTo(75.12, 9);
  expect(placed(78.6)).toBeCloseTo(78.72, 9);
  expect(placed(70.201)).toBeCloseTo(70.32, 9);
  expect(placed(70.2, 'inlineDrawing')).toBeCloseTo(70.32, 9);
});
