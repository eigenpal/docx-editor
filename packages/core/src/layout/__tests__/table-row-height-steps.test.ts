import { expect, test } from 'bun:test';
import { bodyLineId } from '../body-line-id.ts';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { readTableStructure, type SemanticTableRow } from '../semantic-table.ts';
import { layoutRowFragment, type TableFlowDeps } from '../semantic-table-layout.ts';
import { carryTableAutofitScope } from '../table-autofit-context.ts';
import {
  registerTableWidthReuseScope,
  tableMeasureSeed,
  tableWidthReuseScope,
} from '../table-width-reuse-scope.ts';
import { rowHeightSteps, rowBottomAt } from '../table-row-height-steps.ts';
import { measureTableForPagination } from '../table-pagination-measure.ts';
import { cell, load, para, row, styleCascade, table } from './table-row-keep-fixtures.ts';

const deps: TableFlowDeps = {
  measurer: createFixedMeasurer(4.169, 13.72693),
  styleCascade,
  nextLineId: bodyLineId,
  producer: 'test',
};
const spaced =
  '<w:p><w:pPr><w:spacing w:before="45" w:after="17"/></w:pPr><w:r><w:t>first</w:t><w:br/><w:t>second</w:t></w:r></w:p>';
const margins =
  '<w:tcMar><w:top w:w="12" w:type="dxa"/><w:bottom w:w="19" w:type="dxa"/></w:tcMar>';
const mixed =
  '<w:tr>' +
  cell(spaced + para('next'), margins + '<w:vAlign w:val="center"/>') +
  cell('<w:p/>', '<w:vMerge/>') +
  '</w:tr>';

function fixture() {
  const part = load(
    table(
      [row('first'), row('next'), mixed, row('mark'), mixed, row('last')],
      '<w:tblpPr w:vertAnchor="page" w:horzAnchor="page"/>'
    )
  );
  const body = part.root.children.find((n) => n.kind === 'body')!;
  const source = body.children.find((n) => n.kind === 'table')!;
  return readTableStructure(source, 310, 0, styleCascade)!;
}

test('moved row probes repeat the vertical additions at the new origin', () => {
  const { columnWidthsPt, rows } = fixture();
  const place = (row: SemanticTableRow, top: number) =>
    layoutRowFragment(row, columnWidthsPt, 0, top, false, 0, deps);
  for (const row of [
    rows[2]!,
    { ...rows[2]!, height: { rule: 'atLeast' as const, valuePt: 72.12345 } },
  ]) {
    const placed = place(row, 331.771);
    const steps = rowHeightSteps(row, placed.record, deps)!;
    expect(steps).toBeDefined();
    for (const top of [0, 0.1, 101.55, 683.999, 4096.903, 51706.114]) {
      expect(rowBottomAt(steps, top)).toBe(place(row, top).bottom);
    }
  }
  const clipped: SemanticTableRow = { ...rows[2]!, height: { rule: 'exact', valuePt: 10 } };
  expect(rowHeightSteps(clipped, place(clipped, 12).record, deps)).toBeUndefined();
});

test('only matching section inputs reuse probe heights below the page break', () => {
  const structure = fixture();
  const first = { ...deps };
  const section = {};
  carryTableAutofitScope(null, section, false, first);
  registerTableWidthReuseScope(first, false);
  const seed = tableMeasureSeed(first);
  expect(seed).toBeDefined();
  expect(tableWidthReuseScope(first)).toBeUndefined();
  measureTableForPagination(structure, first, 10);
  const second = { ...deps };
  registerTableWidthReuseScope(second, carryTableAutofitScope(section, {}, true, second));
  expect(tableWidthReuseScope(second)).toBe(seed);
  const rows = structure.rows.slice();
  rows[0] = { ...rows[0]!, height: { rule: 'atLeast', valuePt: 54.7181 } };
  const table = { ...structure, rows };
  const measure = (flow: TableFlowDeps) => measureTableForPagination(table, flow, 10);
  expect(measure(second)).toEqual(measure({ ...second }));
  const changed = { ...deps, measurer: createFixedMeasurer(8, 28) };
  registerTableWidthReuseScope(changed, carryTableAutofitScope(section, {}, true, changed));
  expect(tableWidthReuseScope(changed)).toBeUndefined();
  expect(tableMeasureSeed(changed)).not.toBe(seed);
  expect(measure(changed)).toEqual(measure({ ...changed }));
  expect(measure(changed).box.height).not.toBe(measure(second).box.height);
});
