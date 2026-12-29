import { hasFloatingTables } from '../table-float-exclusion.ts';
import { paragraphDocumentOrderOf } from '../paragraph-document-order.ts';
import { positionedTableAnchors } from '../table-float-position.ts';
import { describe, expect, test } from 'bun:test';
import {
  readOoxmlPart,
  serializeOoxmlPart,
  type OoxmlElement,
} from '../../store/package/ooxml-tree.ts';
import { createFixedMeasurer, layoutSemanticDocument } from '../semantic-layout.ts';
import { hitTestPage } from '../semantic-hit-test.ts';
import { readTableStructure, tableOriginX } from '../semantic-table.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const properties =
  '<w:tblW w:type="pct" w:w="5000"/>' +
  '<w:tblLayout w:type="autofit"/><w:tblInd w:type="dxa" w:w="0"/>';
const grid = '<w:tblGrid><w:gridCol w:w="910"/><w:gridCol w:w="3306"/></w:tblGrid>';
const cell = (width: number, text: string, extra = '') =>
  `<w:tc><w:tcPr><w:tcW w:type="pct" w:w="${width}"/>${extra}</w:tcPr>` +
  `<w:p><w:r><w:rPr><w:sz w:val="21"/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:tc>`;
const row = `<w:tr>${cell(1000, '2468.13')}${cell(3500, 'x')}</w:tr>`;
// These grid controls use the traditional authored 108-twip table margins.
// An omitted margin has a separate, smaller application fallback.
const traditionalMargins =
  '<w:tblCellMar><w:left w:type="dxa" w:w="108"/><w:right w:type="dxa" w:w="108"/></w:tblCellMar>';
const fixture = (pr = properties, columns = grid, rows = row) =>
  `<w:tbl><w:tblPr>${pr}${pr.includes('tblCellMar') ? '' : traditionalMargins}</w:tblPr>${columns}${rows}</w:tbl>`;

function open(body = fixture()) {
  const result = readOoxmlPart(
    `<w:document xmlns:w="${W}" xmlns:foreign="urn:not-word"><w:body>${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!result.ok) throw new Error(result.reason);
  const node = result.part.root.children.find(
    (item) => item.kind !== 'textValue' && item.localName === 'body'
  );
  const table = (node as OoxmlElement).children.find((item) => item.kind === 'table')!;
  return { part: result.part, table };
}

function read(xml = fixture(), mode: number | undefined = 11, depth = 0, width = 200) {
  return readTableStructure(
    open(xml).table,
    width,
    depth,
    undefined,
    'all-markup',
    undefined,
    mode
  )!;
}

describe('explicit legacy full-width content alignment', () => {
  test('a percentage float measures from the content margins even at an explicit horizontal offset', () => {
    const position = '<w:tblpPr w:horzAnchor="page" w:tblpX="1018" w:tblpY="-67"/>';
    const xml = fixture(position + properties.replace('5000', '4750'));
    const table = read(xml, 14);
    expect(table.legacyContentAlignment).toBe(true);
    expect(table.columnWidthsPt.reduce((sum, col) => sum + col, 0)).toBeCloseTo(210.8 * 0.95);
    expect(read(xml, 15).legacyContentAlignment).toBeUndefined();
    expect(read(xml.replace('w:tblpY', 'foreign:tblpY')).legacyContentAlignment).toBeUndefined();
    expect(read(xml.replace(position, position + position)).legacyContentAlignment).toBeUndefined();
  });

  test('an automatic float needs a numeric vertical offset and a column-relative width', () => {
    const auto = properties.replace('type="pct" w:w="5000"', 'type="auto" w:w="0"');
    const positioned = (extra = '') => read(fixture(`<w:tblpPr w:tblpY="1" ${extra}/>` + auto));
    expect(positioned().legacyContentAlignment).toBe(true);
    expect(positioned('w:tblpX="120"').legacyContentAlignment).toBeUndefined();
    expect(positioned('w:tblpX="120" w:tblpXSpec="center"').legacyContentAlignment).toBe(true);
    expect(positioned('w:tblpYSpec="top"').legacyContentAlignment).toBeUndefined();
  });

  test('removing side borders on selected rows keeps an automatic table on the same grid', () => {
    const pr =
      '<w:tblW w:type="auto" w:w="0"/><w:tblInd w:type="dxa" w:w="108"/>' +
      '<w:tblBorders><w:left w:val="single" w:sz="4"/><w:right w:val="single" w:sz="4"/></w:tblBorders>';
    const cells = row
      .replace('w:type="pct" w:w="1000"', 'w:type="dxa" w:w="910"')
      .replace('w:type="pct" w:w="3500"', 'w:type="dxa" w:w="3306"');
    const withRule = (xml: string) => {
      const exception = `<w:tblPrEx><w:tblBorders>${xml}</w:tblBorders></w:tblPrEx>`;
      return fixture(pr, grid, cells + cells.replace('<w:tr>', '<w:tr>' + exception));
    };
    const plain = read(fixture(pr, grid, cells + cells), 14);
    const cleared = withRule(
      '<w:top w:val="single" w:sz="12"/><w:start w:val="nil"/><w:end w:val="none"/>' +
        '<w:insideV w:val="none"/>'
    );
    const table = read(cleared, 14);
    expect(table.legacyContentAlignment).toBe(true);
    expect(table.columnWidthsPt).toEqual(plain.columnWidthsPt);
    expect(tableOriginX(table, 200)).toBeCloseTo(0, 6);
    expect(read(cleared, 15).legacyContentAlignment).toBeUndefined();
    // The cell margin covers the inner half of a simple outer rule (CT_Border, §17.4.36).
    const ruled = read(withRule('<w:start w:val="single" w:sz="16"/>'), 14);
    expect(ruled.legacyContentAlignment).toBe(true);
    expect(ruled.columnWidthsPt).toEqual(plain.columnWidthsPt);
    for (const other of [
      '<w:insideV w:val="single" w:sz="16"/>',
      '<w:left/>',
      '<foreign:left w:val="nil"/>',
      '<w:left foreign:val="none"/>',
    ]) {
      expect(read(withRule(other), 14).legacyContentAlignment).toBeUndefined();
    }
  });

  test('table-level geometry survives copied row margins and borders in an automatic table', () => {
    const automatic = properties.replace('type="pct" w:w="5000"', 'type="auto" w:w="0"');
    const borders = '<w:tblBorders><w:left w:val="single" w:sz="4"/></w:tblBorders>';
    const exception = `<w:tblPrEx>${borders}${traditionalMargins}</w:tblPrEx>`;
    const rows = row + row;
    const plain = read(fixture(automatic + borders, grid, rows), 14);
    const copied = read(
      fixture(automatic + borders, grid, rows.replaceAll('<w:tr>', '<w:tr>' + exception)),
      14
    );
    expect(plain.legacyContentAlignment).toBe(true);
    expect(copied.legacyContentAlignment).toBe(true);
    expect(copied.columnWidthsPt).toEqual(plain.columnWidthsPt);
    expect(tableOriginX(copied, 200)).toBe(tableOriginX(plain, 200));

    const changed = exception.replace('w:w="108"', 'w:w="216"');
    const distinct = read(
      fixture(automatic + borders, grid, rows.replace('<w:tr>', '<w:tr>' + changed)),
      14
    );
    expect(distinct.legacyContentAlignment).toBeUndefined();
  });

  test('row exceptions that repeat any table-level property keep the alignment', () => {
    const automatic =
      properties.replace('type="pct" w:w="5000"', 'type="auto" w:w="0"') + '<w:jc w:val="left"/>';
    const rows = row + row;
    const repeat = (kids: string) =>
      rows.replaceAll('<w:tr>', `<w:tr><w:tblPrEx>${kids}</w:tblPrEx>`);
    for (const kids of [
      '<w:tblW w:type="auto" w:w="0"/><w:tblInd w:type="dxa" w:w="0"/>',
      '<w:tblLayout w:type="autofit"/><w:jc w:val="left"/>',
      traditionalMargins,
    ])
      expect(read(fixture(automatic, grid, repeat(kids)), 14).legacyContentAlignment).toBe(true);
    for (const kids of ['<w:tblInd w:type="dxa" w:w="144"/>', '<w:jc w:val="center"/>'])
      expect(
        read(fixture(automatic, grid, repeat(kids)), 14).legacyContentAlignment
      ).toBeUndefined();
  });

  test('a full-width cell keeps an automatic grid aligned across row margin exceptions', () => {
    const automatic = properties.replace('type="pct" w:w="5000"', 'type="auto" w:w="0"');
    const heading = `<w:tr>${cell(5000, 'Heading', '<w:gridSpan w:val="2"/>')}</w:tr>`;
    const exception = (width: string) =>
      row.replace(
        '<w:tr>',
        `<w:tr><w:tblPrEx><w:tblCellMar><w:right w:type="dxa" w:w="${width}"/></w:tblCellMar></w:tblPrEx>`
      );
    const xml = fixture(automatic, grid, heading + exception('28'));
    const aligned = read(xml, 14);
    expect(aligned.legacyContentAlignment).toBe(true);
    expect(tableOriginX(aligned, 200)).toBeCloseTo(-5.4, 8);
    expect(aligned.rows[1]!.cells[1]!.margins.right).toBeCloseTo(1.4, 8);
    expect(read(xml, 15).legacyContentAlignment).toBeUndefined();
    expect(
      read(fixture(automatic, grid, heading + exception('invalid'))).legacyContentAlignment
    ).toBeUndefined();
    expect(
      read(fixture(automatic, grid, row + exception('28'))).legacyContentAlignment
    ).toBeUndefined();
  });

  test('a centered grid retains the skipped column when a merged row changes the side borders', () => {
    const automatic = '<w:tblW w:type="auto" w:w="0"/><w:jc w:val="center"/>';
    const columns = '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="40"/></w:tblGrid>';
    const entry = (span: string) =>
      `<w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/>${span}</w:tcPr><w:p/></w:tc>`;
    const heading =
      '<w:tr><w:trPr><w:gridAfter w:val="1"/><w:wAfter w:w="40" w:type="dxa"/></w:trPr>' +
      entry('') +
      '</w:tr>';
    const rowWithRule = (size: number) =>
      '<w:tr><w:tblPrEx><w:tblBorders>' +
      `<w:left w:val="single" w:sz="${size}"/><w:right w:val="single" w:sz="${size}"/>` +
      '</w:tblBorders></w:tblPrEx>' +
      entry('<w:gridSpan w:val="2"/><w:tcMar><w:left w:type="dxa" w:w="120"/></w:tcMar>') +
      '</w:tr>';
    const source = fixture(automatic, columns, heading + rowWithRule(8));
    const fit = read(source, 14);
    expect(fit.columnWidthsPt).toEqual([200, 2]);
    expect(tableOriginX(fit, 200)).toBeCloseTo(-1);
    expect(fit.rows[1]!.cells[0]!.margins.left).toBe(6);
    expect(read(source, 15).legacyContentAlignment).toBeUndefined();
    const wide = fixture(automatic, columns, heading + rowWithRule(96));
    expect(read(wide, 14).legacyContentAlignment).toBeUndefined();
    expect(
      read(source.replace('w:val="center"', 'w:val="right"'), 14).legacyContentAlignment
    ).toBeUndefined();
  });

  test('a tracked row exception lays out its current properties, not the earlier ones', () => {
    const automatic = properties.replace('type="pct" w:w="5000"', 'type="auto" w:w="0"');
    const wide = traditionalMargins.replaceAll('w:w="108"', 'w:w="216"');
    const tracked = (current: string, earlier: string) =>
      (row + row).replaceAll(
        '<w:tr>',
        `<w:tr><w:tblPrEx>${current}<w:tblPrExChange w:id="1" w:author="A">` +
          `<w:tblPrEx>${earlier}</w:tblPrEx></w:tblPrExChange></w:tblPrEx>`
      );
    const repeated = read(fixture(automatic, grid, tracked(traditionalMargins, wide)), 14);
    expect(repeated.legacyContentAlignment).toBe(true);
    const changed = read(fixture(automatic, grid, tracked(wide, traditionalMargins)), 14);
    expect(changed.legacyContentAlignment).toBeUndefined();
  });

  for (const mode of [11, 12, 14]) {
    test(`mode ${mode} uses the grid-confirmed outer margins without rewriting preferences`, () => {
      const { part, table } = open();
      const before = serializeOoxmlPart(part);
      const structure = readTableStructure(
        table,
        200,
        0,
        undefined,
        'all-markup',
        undefined,
        mode
      )!;
      expect(structure.legacyContentAlignment).toBe(true);
      expect(structure.columnWidthsPt[0]).toBeCloseTo(45.5, 8);
      expect(structure.columnWidthsPt[1]).toBeCloseTo(165.3, 8);
      expect(tableOriginX(structure, 200)).toBeCloseTo(-5.4, 8);
      expect(structure.tableWidth).toEqual({ type: 'pct', value: 100 });
      expect(structure.layoutFixed).toBe(false);
      expect(structure.rows[0]!.cells[0]!.preferredWidth).toEqual({
        type: 'pct',
        value: 20,
      });
      expect(serializeOoxmlPart(part)).toBe(before);
    });
  }

  test('the same immutable table cannot reuse geometry after a mode-only change', () => {
    const { table } = open();
    const structure = (mode?: number) =>
      readTableStructure(table, 200, 0, undefined, 'all-markup', undefined, mode)!;
    const legacy = structure(14);
    expect(structure(14)).toBe(legacy);
    for (const mode of [15, 0, 13, 99, NaN, Infinity]) {
      const modern = structure(mode);
      expect(modern.legacyContentAlignment).toBeUndefined();
      expect(modern.columnWidthsPt.reduce((a, b) => a + b, 0)).toBeCloseTo(200, 8);
      expect(tableOriginX(modern, 200)).toBe(0);
      expect(structure(14).columnWidthsPt[0]).toBeCloseTo(45.5, 8);
    }
  });

  // The reference box holds for every alignment, indent, layout and direction, whatever the
  // authored grid states; the grid only reconciles fiftieth-percent rounding when it agrees.
  const referenceShapes: [string, string][] = [
    ['fixed', fixture(properties.replace('autofit', 'fixed'))],
    [
      'automatic width',
      fixture(properties.replace('type="pct" w:w="5000"', 'type="auto" w:w="0"')),
    ],
    ['partial width', fixture(properties.replace('w:w="5000"', 'w:w="4500"'))],
    ['wrapped oversized percentage', fixture(properties.replace('w:w="5000"', 'w:w="999999"'))],
    ['positive indent', fixture(properties.replace('type="dxa" w:w="0"', 'type="dxa" w:w="120"'))],
    ['negative indent', fixture(properties.replace('type="dxa" w:w="0"', 'type="dxa" w:w="-120"'))],
    ['right', fixture(properties + '<w:jc w:val="right"/>')],
    ['RTL', fixture(properties + '<w:bidiVisual/>')],
    ['missing grid', fixture(properties, '')],
    ['different grid total', fixture(properties, grid.replace('3306', '3106'))],
    ['zero column', fixture(properties, grid.replace('910', '0'))],
    ['unbounded column', fixture(properties, grid.replace('910', '999999999'))],
    ['foreign grid attribute', fixture(properties, grid.replace('w:w="910"', 'foreign:w="910"'))],
  ];
  for (const [name, xml] of referenceShapes) {
    test(`${name} uses the content-aligned reference box`, () => {
      const structure = read(xml);
      expect(structure.legacyContentAlignment).toBe(true);
      expect(structure.columnWidthsPt.every((width) => Number.isFinite(width) && width > 0)).toBe(
        true
      );
    });
  }

  const controls: [string, string][] = [
    ['invalid alignment', fixture(properties + '<w:jc w:val="typo"/>')],
    ['floating', fixture(properties + '<w:tblpPr w:horzAnchor="text"/>')],
    ['separated cells', fixture(properties + '<w:tblCellSpacing w:type="dxa" w:w="20"/>')],
    ['foreign width element', fixture(properties.replace('w:tblW', 'foreign:tblW'))],
    ['duplicate width', fixture(properties + '<w:tblW w:type="pct" w:w="5000"/>')],
    ['foreign sibling width', fixture(properties + '<foreign:tblW w:type="auto" w:w="0"/>')],
    [
      'duplicate automatic width',
      fixture(
        properties.replace('w:type="pct"', 'w:type="auto"') + '<w:tblW w:type="auto" w:w="0"/>'
      ),
    ],
    [
      'varying outside margins',
      fixture(
        properties,
        grid,
        row +
          `<w:tr>${cell(1000, 'y', '<w:tcMar><w:left w:w="120" w:type="dxa"/></w:tcMar>')}${cell(3500, 'z')}</w:tr>`
      ),
    ],
  ];
  test('a lone short row aligns its content: the columns it leaves take no width', () => {
    const structure = read(fixture(properties, grid, `<w:tr>${cell(1000, 'x')}</w:tr>`));
    expect(structure.legacyContentAlignment).toBe(true);
    expect(structure.columnWidthsPt).toHaveLength(1);
  });
  for (const [name, xml] of controls) {
    test(`${name} stays on the ordinary width path`, () => {
      const structure = read(xml);
      expect(structure.legacyContentAlignment).toBeUndefined();
      expect(structure.columnWidthsPt.every((width) => Number.isFinite(width) && width > 0)).toBe(
        true
      );
    });
  }

  test('nested tables and invalid available widths are not opted in', () => {
    expect(read(fixture(), 11, 1).legacyContentAlignment).toBeUndefined();
    for (const width of [0, -1, NaN, Infinity, 5000]) {
      expect(read(fixture(), 11, 0, width).legacyContentAlignment).toBeUndefined();
    }
  });

  test('authored margins, not a fixed allowance, define the reference box', () => {
    const xml = fixture(
      properties +
        '<w:tblCellMar><w:left w:w="80" w:type="dxa"/>' +
        '<w:right w:w="160" w:type="dxa"/></w:tblCellMar>',
      grid.replace('3306', '3330')
    );
    const structure = read(xml);
    expect(structure.legacyContentAlignment).toBe(true);
    expect(structure.columnWidthsPt.reduce((a, b) => a + b, 0)).toBeCloseTo(212, 8);
    expect(tableOriginX(structure, 200)).toBe(-4);
  });

  test('a wider cell preference still participates in width reconciliation', () => {
    const structure = read(fixture(properties, grid, row.replace('w:w="1000"', 'w:w="2000"')));
    expect(structure.legacyContentAlignment).toBe(true);
    expect(structure.columnWidthsPt[0]).toBeGreaterThan(45.5);
    expect(structure.columnWidthsPt.reduce((a, b) => a + b, 0)).toBeCloseTo(210.8, 8);
  });

  test('rounding a fiftieth-percent preference does not steal width from other columns', () => {
    const columns =
      '<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="1000"/><w:gridCol w:w="3240"/></w:tblGrid>';
    const margins =
      '<w:tblCellMar><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar>';
    const rows = `<w:tr>${cell(1603, 'x')}${cell(801, 'y')}${cell(2596, 'z')}</w:tr>`;
    const legacy = read(fixture(properties + margins, columns, rows), 11, 0, 300);
    expect(legacy.columnWidthsPt).toEqual([100, 50, 162]);
    expect(legacy.rows[0]!.cells[0]!.preferredWidth).toEqual({
      type: 'pct',
      value: 32.06,
    });
    const modern = read(fixture(properties + margins, columns, rows), 15, 0, 300);
    expect(modern.columnWidthsPt.reduce((a, b) => a + b, 0)).toBeCloseTo(300, 8);
    const wider = read(
      fixture(properties + margins, columns, rows.replace('1603', '1610')),
      11,
      0,
      300
    );
    expect(wider.columnWidthsPt[0]).toBeGreaterThan(100);
    const precise = read(
      fixture(properties + margins, columns, rows.replace('w:w="1603"', 'w:w="32.061%"')),
      11,
      0,
      300
    );
    expect(precise.columnWidthsPt[0]).toBeGreaterThan(100);
  });

  for (const margin of [
    '<foreign:left w:w="1000" w:type="dxa"/>',
    '<w:left foreign:w="1000" w:type="dxa"/>',
    '<w:left w:w="1000" w:type="pct"/>',
    '<w:left w:w="1000" w:type="auto"/>',
    '<w:left w:w="1000" foreign:type="dxa"/>',
    '<w:left w:w="1000" w:type="dxa"/><w:start w:w="1000" w:type="dxa"/>',
  ]) {
    test(`unsupported margin cannot supply negative-origin evidence: ${margin}`, () => {
      const columns = grid.replace('3306', '4198');
      const tableMargin = fixture(properties + `<w:tblCellMar>${margin}</w:tblCellMar>`, columns);
      expect(read(tableMargin).legacyContentAlignment).toBeUndefined();
      const cells = `<w:tr>${cell(1000, 'x', `<w:tcMar>${margin}</w:tcMar>`)}${cell(3500, 'y')}</w:tr>`;
      expect(read(fixture(properties, columns, cells)).legacyContentAlignment).toBeUndefined();
    });
  }

  test('pagination, text and hit testing share the shifted grid', () => {
    const { part } = open(fixture(properties, grid, row.repeat(30)));
    const result = layoutSemanticDocument(part, 0, {
      compatibilityMode: 11,
      measurer: createFixedMeasurer(4.9, 15.6),
      geometry: {
        width: 344,
        height: 120,
        margin: { left: 72, right: 72, top: 10, bottom: 10 },
      },
    });
    expect(result.pages.length).toBeGreaterThan(1);
    let seenRows = 0;
    for (const page of result.pages) {
      for (const table of page.fragments) {
        if (table.kind !== 'table') continue;
        expect(table.box.x).toBeCloseTo(-5.4, 8);
        expect(table.box.width).toBeCloseTo(210.8, 8);
        expect(table.columnEdges[1]).toBeCloseTo(45.5, 8);
        for (const row of table.rows) {
          seenRows += 1;
          const first = row.cells[0]!;
          expect(first.box.x).toBeCloseTo(-5.4, 8);
          const paragraph = first.blocks[0]!;
          expect(paragraph.kind).toBe('paragraph');
          if (paragraph.kind !== 'paragraph') throw new Error('missing paragraph');
          expect(paragraph.lines).toHaveLength(1);
          const line = paragraph.lines[0]!;
          expect(line.spans.map((span) => span.text).join('')).toBe('2468.13');
          expect(line.spans[0]!.box.x).toBeCloseTo(0, 8);
          const hit = hitTestPage(result, page.index, {
            x: line.spans[0]!.box.x + 1,
            y: line.box.y + line.box.height / 2,
          });
          expect(hit?.position.paragraphId).toBe(paragraph.id.replace(/#f\d+$/, ''));
        }
      }
    }
    expect(seenRows).toBe(30);
  });
});

test('document-order and float-anchor probes retain the same table memo in explicit modes', () => {
  for (const mode of [14, 15]) {
    const { table } = open();
    const blocks = [{ kind: 'table' as const, table, key: 'table' }];
    const first = readTableStructure(table, 200, 0, undefined, 'all-markup', undefined, mode);
    hasFloatingTables([table], 200, undefined, 'all-markup', undefined, mode);
    paragraphDocumentOrderOf(blocks, 200, undefined, 'all-markup', undefined, mode);
    positionedTableAnchors(blocks, 200, undefined, 'all-markup', undefined, mode);
    expect(readTableStructure(table, 200, 0, undefined, 'all-markup', undefined, mode)).toBe(first);
  }
});

test('implicit legacy defaults and centered percentages use a grid-confirmed margin basis', () => {
  for (const alignment of ['left', 'center']) {
    for (const pct of [70, 100]) {
      const totalTwips = Math.round(((210.8 * pct) / 100) * 20);
      // A stated zero indent: without it, and without a table style, a left table's outer edge
      // (not its content) meets the text edge.
      const xml = fixture(
        `<w:tblW w:type="pct" w:w="${pct * 50}"/><w:jc w:val="${alignment}"/><w:tblInd w:w="0" w:type="dxa"/>`,
        `<w:tblGrid><w:gridCol w:w="${Math.floor(totalTwips / 2)}"/><w:gridCol w:w="${totalTwips - Math.floor(totalTwips / 2)}"/></w:tblGrid>`,
        `<w:tr>${cell(2500, 'one')}${cell(2500, 'two')}</w:tr>`
      );
      const { table, part } = open(xml);
      const before = serializeOoxmlPart(part);
      const legacy = readTableStructure(table, 200, 0)!;
      const width = legacy.columnWidthsPt.reduce((a, b) => a + b, 0);
      expect(legacy.legacyContentAlignment).toBe(true);
      expect(width).toBeCloseTo((210.8 * pct) / 100, 6);
      expect(tableOriginX(legacy, 200)).toBeCloseTo(
        alignment === 'left' ? -5.4 : (200 - width) / 2,
        6
      );
      const modern = readTableStructure(table, 200, 0, undefined, 'all-markup', undefined, 15)!;
      expect(modern.legacyContentAlignment).toBeUndefined();
      expect(modern.columnWidthsPt.reduce((a, b) => a + b, 0)).toBeCloseTo((200 * pct) / 100, 6);
      expect(serializeOoxmlPart(part)).toBe(before);
    }
  }
});
