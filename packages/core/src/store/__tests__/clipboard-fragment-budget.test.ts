// A fragment any page can write must not grow on paste. Its zip can name one chart from
// thousands of drawings, and each copy of the chart costs all of its nodes.

import { expect, test } from 'bun:test';
import { readFragmentPackage } from '../package/fragment-package-read.ts';
import { withinFragmentBudget } from '../store/clipboard-fragment-budget.ts';
import { expandedForCells } from '../store/fragment-cell-source.ts';
import { MAX_FRAGMENT_NODES } from '../store/tree-op-fragment.ts';
import { markOwnFragment } from '../store/clipboard-own-fragment.ts';
import { TreePackageStore } from '../store/tree-package-store.ts';
import { classicBarChartSpace } from './chartex-fixture.ts';
import {
  all,
  attr,
  blank,
  docBytes,
  para,
  pasteInto,
  targetOf,
} from './clipboard-round-trip-fixture.ts';

const CHART = 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml';
const drawing = (id: string): string =>
  '<w:r><w:drawing><wp:inline><wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="C"/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">' +
  `<c:chart r:id="${id}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

/** `count` drawings, each with a relationship of its own to one of `charts` charts. */
function chartFragment(count: number, charts: number, points = 0): Uint8Array {
  const extra = '<c:pt idx="0"><c:v>1</c:v></c:pt>'.repeat(points);
  const xml = classicBarChartSpace().replace(
    '</c:chartSpace>',
    `<c:extLst><c:ext uri="x">${extra}</c:ext></c:extLst></c:chartSpace>`
  );
  const each = <T>(length: number, make: (index: number) => T): T[] =>
    Array.from({ length }, (_, index) => make(index));
  return docBytes({
    body: each(count, (i) => para(drawing(`r${i}`))).join(''),
    rels: each(count, (i) => [`r${i}`, 'chart', `charts/chart${i % charts}.xml`] as const),
    files: Object.fromEntries(each(charts, (i) => [`word/charts/chart${i}.xml`, xml])),
    types: Object.fromEntries(each(charts, (i) => [`/word/charts/chart${i}.xml`, CHART])),
  });
}

test('many relationships to one chart land one copy of it', () => {
  const target = blank();
  const { pkg, blocks } = pasteInto(target, chartFragment(1_000, 1), 'foreign');
  expect(pkg.parts.size).toBe(target.parts.size + 1);
  const targets = all(blocks, 'chart').map((node) => targetOf(pkg, attr(node, 'id')!));
  expect(targets).toHaveLength(1_000);
  expect(new Set(targets).size).toBe(1);
  expect(targets[0]).not.toBeNull();
});

test('charts of their own stay separate', () => {
  const { pkg, blocks } = pasteInto(blank(), chartFragment(3, 3), 'foreign');
  const targets = all(blocks, 'chart').map((node) => targetOf(pkg, attr(node, 'id')!));
  expect(new Set(targets).size).toBe(3);
});

test('objects over the node budget paste only in the page that copied them', () => {
  const bytes = chartFragment(12, 12, 15_000);
  const paste = () => {
    const pkg = blank();
    const store = new TreePackageStore(pkg, pkg.parts.get(pkg.mainDocumentPart)!);
    const [paragraph] = all([store.currentPackage().parts.get(pkg.mainDocumentPart)!.root], 'p');
    return store.applyFragmentPaste(
      { kind: 'body' },
      { paragraphId: paragraph!.id, offset: 0, fragmentBytes: bytes, lastMarkCovered: true }
    );
  };
  expect(paste()).toMatchObject({ ok: false, detail: 'fragment-over-budget' });
  markOwnFragment(bytes);
  expect(paste().ok).toBe(true);
}, 30_000);

test('the budget charges the chart data for each cell before the paste allocates it', () => {
  const doc = readFragmentPackage(chartFragment(1, 1, 2000), false);
  if (!doc.ok) throw new Error(doc.reason);
  const cells = Array.from({ length: 100 }, (_, column) => ({ row: 0, column }));
  const expanded = expandedForCells(doc.package, cells, MAX_FRAGMENT_NODES);
  if (!expanded || expanded === 'over-budget') throw new Error('expected the cell bodies to fit');
  expect(withinFragmentBudget(doc.package, 'foreign')).toBe(true);
  expect(withinFragmentBudget(expanded.pkg, 'foreign', expanded.chartCells)).toBe(false);
});
