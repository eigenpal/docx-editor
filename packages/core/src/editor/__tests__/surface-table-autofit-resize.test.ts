// A column drag in an autofit table (`w:tblLayout`, ECMA-376 Part 1 17.4.52) starts from the
// painted column widths, not the stored `w:gridCol` values (17.4.16), and keeps autofit layout.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, describe, expect, test } from 'bun:test';
import { strToU8, zipSync } from 'fflate';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import type { TableCommandPlan } from '../table-command-plan.ts';
import { readEditableTableTopology } from '../../store/store/tree-op-table-topology.ts';
import { wmlAttributeValue, wmlChildNamed } from '../../store/store/tree-op-table-shared.ts';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OD = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

function docx(body: string): Uint8Array {
  return zipSync({
    '[Content_Types].xml': strToU8(
      `<Types xmlns="${CT}"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
    ),
    '_rels/.rels': strToU8(
      `<Relationships xmlns="${REL}"><Relationship Id="rId1" Type="${OD}" Target="word/document.xml"/></Relationships>`
    ),
    'word/document.xml': strToU8(
      `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
    ),
  });
}

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const tc = (text: string, twips: number) =>
  `<w:tc><w:tcPr><w:tcW w:w="${twips}" w:type="dxa"/></w:tcPr>${p(text)}</w:tc>`;

/** The middle column's stored width is too narrow for its word, so autofit paints it wider. */
function table(layout: string): string {
  const widths = [3000, 300, 2700];
  const row = (texts: readonly string[]) =>
    `<w:tr>${texts.map((text, i) => tc(text, widths[i]!)).join('')}</w:tr>`;
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/>${layout}</w:tblPr><w:tblGrid>` +
    widths.map((width) => `<w:gridCol w:w="${width}"/>`).join('') +
    `</w:tblGrid>${row(['Carrier', 'Premiumpremium', 'Notes'])}${row(['a', 'b', 'c'])}</w:tbl>`
  );
}

interface Mounted {
  readonly surface: PaginatedSurface;
  readonly pages: HTMLElement;
  readonly furniture: HTMLElement;
}

afterEach(() => {
  for (const node of [...document.body.children]) node.remove();
});

function mount(body: string): Mounted {
  const container = document.createElement('div');
  document.body.append(container);
  const result = mountPaginatedSurface(container, docx(body), { scale: 1 });
  if (!result.ok) throw new Error(result.reason);
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  Object.defineProperty(pages, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({ left: 0, top: 0, right: 1000, bottom: 1000, width: 1000, height: 1000 }),
  });
  pages.focus();
  const furniture = container.querySelector<HTMLElement>('.docx-table-furniture')!;
  return { surface: result.surface, pages, furniture };
}

function tableFragment(surface: PaginatedSurface) {
  const fragment = surface.layout().pages[0]!.fragments.find((f) => f.kind === 'table');
  if (fragment?.kind !== 'table') throw new Error('expected table');
  return fragment;
}

function pointerAt(
  surface: PaginatedSurface,
  x: number,
  y: number,
  type: string,
  buttons = 0
): PointerEvent {
  const box = surface.layout().pages[0]!.contentBox;
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    buttons,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: box.x + x,
    clientY: box.y + y,
  });
}

/** Drag the divider at the right of column `edge - 1` by `movePt`; return the plan. */
async function dragDivider(
  mounted: Mounted,
  edge: number,
  movePt: number,
  handleSelector = '.docx-table-divider-handle'
): Promise<TableCommandPlan> {
  const fragment = tableFragment(mounted.surface);
  const x = fragment.box.x + fragment.columnEdges[edge]!;
  const y = fragment.box.y + fragment.rows[0]!.box.height / 2;
  for (const wait of [200, 20]) {
    mounted.pages.dispatchEvent(pointerAt(mounted.surface, x, y, 'pointermove'));
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
  const handle = mounted.furniture.querySelector<HTMLElement>(handleSelector);
  if (!handle) throw new Error('no divider handle');
  const plans: TableCommandPlan[] = [];
  const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
  mounted.surface.applyTableCommandPlan = (plan) => {
    plans.push(plan);
    return original(plan);
  };
  handle.dispatchEvent(pointerAt(mounted.surface, x, y, 'pointerdown', 1));
  document.dispatchEvent(pointerAt(mounted.surface, x + movePt, y, 'pointermove', 1));
  document.dispatchEvent(pointerAt(mounted.surface, x + movePt, y, 'pointerup'));
  expect(plans.length).toBe(1);
  return plans[0]!;
}

function paintedTwips(edges: readonly number[]): number[] {
  return edges.slice(1).map((edge, i) => Math.round((edge - edges[i]!) * 20));
}

function storedTable(surface: PaginatedSurface) {
  const part = surface.session.part();
  const fragment = tableFragment(surface);
  const topology = readEditableTableTopology(part.root, fragment.tableId);
  if (!topology.ok) throw new Error(topology.reason);
  const tblPr = wmlChildNamed(topology.topology.table, 'tblPr')!;
  return {
    grid: topology.topology.gridColumns.map((col) => Number(wmlAttributeValue(col, 'w'))),
    layout: wmlChildNamed(tblPr, 'tblLayout'),
  };
}

describe('column drag in an autofit table', () => {
  test('starts from the painted widths, moves only the two columns, and keeps autofit', async () => {
    const mounted = mount(table(''));
    const painted = paintedTwips(tableFragment(mounted.surface).columnEdges);
    expect(painted).not.toEqual(storedTable(mounted.surface).grid);

    const plan = await dragDivider(mounted, 1, -10);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const op = plan.ops[0]!;
    expect(op.op).toBe('setTableColumnWidths');
    if (op.op !== 'setTableColumnWidths') return;
    expect(op.layoutWidthsTwips).toEqual(painted);
    expect(op.leftWidthTwips).toBe(painted[0]! - 200);
    expect(op.rightWidthTwips).toBe(painted[1]! + 200);

    const after = storedTable(mounted.surface);
    expect(after.grid).toEqual([painted[0]! - 200, painted[1]! + 200, painted[2]!]);
    expect(after.layout).toBeUndefined();
    // The third column keeps its painted width.
    expect(paintedTwips(tableFragment(mounted.surface).columnEdges)[2]).toBe(painted[2]);
  });

  test('widening a narrow column starts at its painted edge', async () => {
    const mounted = mount(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="113"/><w:gridCol w:w="1247"/></w:tblGrid>' +
        `<w:tr>${tc('', 113)}${tc('Notes', 1247)}</w:tr></w:tbl>`
    );
    const painted = paintedTwips(tableFragment(mounted.surface).columnEdges);
    expect(painted[0]!).toBeLessThan(300);
    const plan = await dragDivider(mounted, 1, 15);
    expect(plan.ok).toBe(true);
    expect(storedTable(mounted.surface).grid).toEqual([painted[0]! + 300, painted[1]! - 300]);
  });

  test('a right-to-left table maps the painted widths to grid order', async () => {
    const mounted = mount(table('<w:bidiVisual/>'));
    const physical = paintedTwips(tableFragment(mounted.surface).columnEdges);
    const grid = [...physical].reverse();
    // Physical edge 1 sits between grid columns 2 (left) and 1 (right).
    const plan = await dragDivider(mounted, 1, 10);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const op = plan.ops[0]!;
    if (op.op !== 'setTableColumnWidths') throw new Error(op.op);
    expect(op.layoutWidthsTwips).toEqual(grid);
    expect(storedTable(mounted.surface).grid).toEqual([grid[0]!, grid[1]! - 200, grid[2]! + 200]);
  });

  test('a right edge drag below the minimum width stops at the minimum', async () => {
    const mounted = mount(table(''));
    const painted = paintedTwips(tableFragment(mounted.surface).columnEdges);
    const plan = await dragDivider(mounted, 3, -400, '.docx-table-edge-handle-right');
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const op = plan.ops[0]!;
    if (op.op !== 'setTableRightEdgeWidth') throw new Error(op.op);
    expect(op.columnWidthTwips).toBe(300);
    expect(op.tableWidthTwips).toBe(painted[0]! + painted[1]! + 300);
  });

  test('a fixed table starts from its grid widths and keeps fixed layout', async () => {
    const mounted = mount(table('<w:tblLayout w:type="fixed"/>'));
    const plan = await dragDivider(mounted, 2, 10);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const op = plan.ops[0]!;
    if (op.op !== 'setTableColumnWidths') throw new Error(op.op);
    expect(op.layoutWidthsTwips).toBeUndefined();
    expect(op.leftWidthTwips + op.rightWidthTwips).toBe(300 + 2700);
    const after = storedTable(mounted.surface);
    expect(wmlAttributeValue(after.layout!, 'type')).toBe('fixed');
    expect(after.grid).toEqual([3000, 500, 2500]);
  });
});
