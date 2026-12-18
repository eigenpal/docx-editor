import { expect, test } from 'bun:test';
import { createFixedMeasurer } from '../fixed-measurer.ts';
import { drainLayoutSteps } from '../layout-steps.ts';
import {
  prepareLargeTableStructures,
  readTableStructure,
  readTableStructureFresh,
  readTableStructureSteps,
} from '../semantic-table.ts';
import { autofitContextOf } from '../table-autofit-widths.ts';
import { cachedTableStructure } from '../table-structure-cache.ts';
import { load } from './table-row-keep-fixtures.ts';
import type { OoxmlElement } from '../../store/package/ooxml-tree.ts';

function fixture() {
  const part = load('<w:tbl><w:tblPr/><w:tblGrid/><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>');
  const body = part.root.children.find((node) => node.kind === 'body') as OoxmlElement;
  return body.children.find((node) => node.kind === 'table') as OoxmlElement;
}
const context = {
  contentWidthPt: 300,
  depth: 0,
  styleCascade: undefined,
  displayMode: 'all-markup' as const,
  authorFilter: undefined,
  compatibilityMode: 15,
  textBox: false,
};

test('table cache retains both update inputs and evicts older versions', () => {
  const first = fixture();
  // Empty answers exercise cache ownership without a structure carry hiding a read.
  const second = { ...first };
  const third = { ...first };
  let reads = 0;
  const read = () => {
    reads++;
    return null;
  };
  cachedTableStructure(first, context, read);
  cachedTableStructure(second, context, read);
  cachedTableStructure(first, context, read);
  cachedTableStructure(second, context, read);
  expect(reads).toBe(2);
  cachedTableStructure(third, context, read);
  cachedTableStructure(second, context, read);
  expect(reads).toBe(3);
  cachedTableStructure(first, context, read);
  expect(reads).toBe(4);
});

test('table cache separates measurement and revision display contexts', () => {
  const source = fixture();
  let reads = 0;
  const read = () => {
    reads++;
    return null;
  };
  cachedTableStructure(source, context, read);
  cachedTableStructure(source, { ...context, contentWidthPt: 200 }, read);
  cachedTableStructure(source, { ...context, displayMode: 'original' }, read);
  cachedTableStructure(source, context, read);
  expect(reads).toBe(3);
});

test('table cache bounds retained width contexts', () => {
  const source = fixture();
  let reads = 0;
  const read = () => {
    reads++;
    return null;
  };
  for (let width = 100; width < 110; width++)
    cachedTableStructure(source, { ...context, contentWidthPt: width }, read);
  expect(reads).toBe(10);
  cachedTableStructure(source, { ...context, contentWidthPt: 109 }, read);
  expect(reads).toBe(10);
  cachedTableStructure(source, { ...context, contentWidthPt: 100 }, read);
  expect(reads).toBe(11);
});

function longTable() {
  const row = (text: string) =>
    '<w:tr><w:tc><w:p><w:r><w:t>' + text + '</w:t></w:r></w:p></w:tc><w:tc><w:p/></w:tc></w:tr>';
  const part = load(
    '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="400"/><w:gridCol w:w="1600"/></w:tblGrid>' +
      row('a').repeat(530) +
      row('unbreakable') +
      '</w:tbl>'
  );
  const body = part.root.children.find((node) => node.kind === 'body') as OoxmlElement;
  return body.children.find((node) => node.kind === 'table') as OoxmlElement;
}

test('cancelling table preparation between rows leaves no partial table for the next pass', () => {
  const table = longTable();
  const prepare = () =>
    prepareLargeTableStructures([table], 300, undefined, 'all-markup', undefined, 15);
  const partial = prepare();
  for (let i = 0; i < 3; i++) expect(partial.next().done).toBe(false);
  partial.return();
  expect(cachedTableStructure(table, context)).toBeUndefined();
  drainLayoutSteps(prepare());
  const resolved = cachedTableStructure(table, context)!;
  expect(resolved.rows).toHaveLength(531);
  expect(resolved).toEqual(readTableStructureFresh(table, 300, undefined, 15));
  expect(prepare().next().done).toBe(true);
  expect(readTableStructure(table, 300, 0, undefined, 'all-markup', undefined, 15)).toBe(resolved);
  expect(cachedTableStructure(table, { ...context, displayMode: 'original' })).toBeUndefined();
});

test('column fitting pauses between rows and still measures the widest cell in the last row', () => {
  const table = longTable();
  const fit = autofitContextOf({ measurer: createFixedMeasurer(6, 12) });
  const steps = () =>
    readTableStructureSteps(table, 300, 0, undefined, 'all-markup', undefined, 15, fit);
  drainLayoutSteps(
    prepareLargeTableStructures([table], 300, undefined, 'all-markup', undefined, 15)
  );
  const partial = steps();
  expect(partial.next().done).toBe(false);
  partial.return(null);
  const resumed = steps();
  expect(resumed.next().done).toBe(false);
  expect(resumed.next().done).toBe(false);
  const fitted = drainLayoutSteps(resumed)!;
  const fresh = readTableStructure(
    longTable(),
    300,
    0,
    undefined,
    'all-markup',
    undefined,
    15,
    fit
  )!;
  expect(fitted.columnWidthsPt[0]).toBeGreaterThan(20);
  expect(fitted.columnWidthsPt).toEqual(fresh.columnWidthsPt);
  expect(steps().next().done).toBe(true);
});
