// Core table interaction furniture — pointer FSM over semantic geometry.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test, afterEach } from 'bun:test';
import { zipSync, strToU8 } from 'fflate';
import {
  mountPaginatedSurface,
  type PaginatedSurface,
  type PaginatedSurfaceOptions,
} from '../paginated-surface.ts';
import type { TableCommandPlan } from '../table-command-plan.ts';
import { readEditableTableTopology } from '../../store/store/tree-op-table-topology.ts';
import { wmlAttributeValue, wmlChildNamed } from '../../store/store/tree-op-table-shared.ts';
import { MIN_TABLE_ROW_HEIGHT_TWIPS } from '../../store/store/table-constraints.ts';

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
const tc = (content: string, twips?: number) =>
  twips === undefined
    ? `<w:tc>${content}</w:tc>`
    : `<w:tc><w:tcPr><w:tcW w:w="${twips}" w:type="dxa"/></w:tcPr>${content}</w:tc>`;
const tr = (cells: string) => `<w:tr>${cells}</w:tr>`;

const TABLE =
  '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `${tr(tc(p('A1'), 3000) + tc(p('B1'), 3000))}${tr(tc(p('A2'), 3000) + tc(p('B2'), 3000))}</w:tbl>`;

// Fixed layout keeps the painted columns at their grid widths, so a drag has room to move.
const NESTED_INDENTED =
  `${p('lead')}` +
  '<w:tbl><w:tblPr><w:tblInd w:w="720" w:type="dxa"/><w:tblLayout w:type="fixed"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="4000"/><w:gridCol w:w="2000"/></w:tblGrid>' +
  `${tr(
    tc(
      '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="1500"/></w:tblGrid>' +
        `${tr(tc(p('I1')) + tc(p('I2')))}</w:tbl>` +
        p('after')
    ) + tc(p('right'))
  )}</w:tbl>`;

const MARGIN = 72;

afterEach(() => {
  document.getSelection()?.removeAllRanges();
  for (const node of [...document.body.children]) {
    if (node instanceof HTMLElement && node.querySelector('.docx-pages, .docx-table-furniture')) {
      node.remove();
    }
  }
});

interface Mounted {
  readonly surface: PaginatedSurface;
  readonly container: HTMLElement;
  readonly pages: HTMLElement;
  readonly furniture: HTMLElement;
}

function mount(body: string, scale = 1, options: PaginatedSurfaceOptions = {}): Mounted {
  const container = document.createElement('div');
  document.body.append(container);
  const result = mountPaginatedSurface(container, docx(body), { scale, ...options });
  if (!result.ok) throw new Error(`${result.reason}: ${result.detail ?? ''}`);
  const pages = container.querySelector<HTMLElement>('.docx-pages')!;
  const furniture = container.querySelector<HTMLElement>('.docx-table-furniture')!;
  stubRect(pages, { left: 100, top: 50 });
  pages.focus();
  return { surface: result.surface, container, pages, furniture };
}

function stubRect(element: HTMLElement, rect: { left: number; top: number }): void {
  Object.defineProperty(element, 'getBoundingClientRect', {
    configurable: true,
    value: () => ({
      left: rect.left,
      top: rect.top,
      right: rect.left + 1000,
      bottom: rect.top + 1000,
      width: 1000,
      height: 1000,
      x: rect.left,
      y: rect.top,
    }),
  });
}

const clientOf = (x: number, y: number) => ({
  clientX: 100 + MARGIN + x,
  clientY: 50 + MARGIN + y,
});

function pointer(type: string, x: number, y: number, init: PointerEventInit = {}): PointerEvent {
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    ...clientOf(x, y),
    ...init,
  });
}

function pointerAtPageContent(
  surface: PaginatedSurface,
  pages: HTMLElement,
  pageIndex: number,
  contentX: number,
  contentY: number,
  type = 'pointermove',
  init: PointerEventInit = {},
  scale = 1
): PointerEvent {
  const layout = surface.layout();
  const page = layout.pages[pageIndex]!;
  const rect = pages.getBoundingClientRect();
  const sheetX = page.contentBox.x + contentX;
  const sheetY = page.contentBox.y + contentY;
  return new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    button: 0,
    pointerId: 1,
    pointerType: 'mouse',
    clientX: rect.left + sheetX * scale,
    clientY: rect.top + sheetY * scale,
    ...init,
  });
}

async function revealDividerAt(
  mounted: Mounted,
  pageIndex: number,
  contentX: number,
  contentY: number,
  scale = 1
): Promise<HTMLElement> {
  mounted.pages.dispatchEvent(
    pointerAtPageContent(
      mounted.surface,
      mounted.pages,
      pageIndex,
      contentX,
      contentY,
      'pointermove',
      {},
      scale
    )
  );
  await new Promise((resolve) => setTimeout(resolve, 200));
  mounted.pages.dispatchEvent(
    pointerAtPageContent(
      mounted.surface,
      mounted.pages,
      pageIndex,
      contentX,
      contentY,
      'pointermove',
      {},
      scale
    )
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  const handle = mounted.furniture.querySelector<HTMLElement>('.docx-table-divider-handle');
  expect(handle).not.toBeNull();
  return handle!;
}

function tableOnPage(layout: ReturnType<PaginatedSurface['layout']>, pageIndex = 0) {
  const table = layout.pages[pageIndex]!.fragments.find((fragment) => fragment.kind === 'table');
  if (!table || table.kind !== 'table') throw new Error('expected table');
  return table;
}

function innerTableOnPage(layout: ReturnType<PaginatedSurface['layout']>, pageIndex = 0) {
  const outer = tableOnPage(layout, pageIndex);
  for (const row of outer.rows) {
    for (const cell of row.cells) {
      const nested = cell.blocks.find((block) => block.kind === 'table');
      if (nested?.kind === 'table') return nested;
    }
  }
  throw new Error('expected nested table');
}

function planTargetTableId(plan: TableCommandPlan): string | null {
  if (!plan.ok) return null;
  return JSON.stringify(plan.ops).match(/"tableId":"([^"]+)"/)?.[1] ?? null;
}

describe('surface table interaction furniture', () => {
  test('furniture layer exists as contenteditable=false sibling without aria-hidden', () => {
    const { furniture } = mount(TABLE);
    expect(furniture).toBeTruthy();
    expect(furniture.getAttribute('contenteditable')).toBe('false');
    expect(furniture.getAttribute('aria-hidden')).toBeNull();
    expect(furniture.style.pointerEvents).toBe('none');
  });

  test('a borderless grid offers the resize cursor immediately but delays the full guide', async () => {
    const { pages, furniture, surface } = mount(TABLE);
    const layout = surface.layout();
    const table = tableOnPage(layout);
    const x = table.box.x + table.columnEdges[1]!;
    const y = table.box.y + table.rows[0]!.box.height / 2;
    pages.dispatchEvent(pointer('pointermove', x, y));
    const handle = furniture.querySelector<HTMLElement>('.docx-table-divider-handle');
    expect(handle).not.toBeNull();
    expect(handle!.style.cursor).toBe('col-resize');
    expect(handle!.dataset.active).toBeUndefined();
    expect(parseFloat(handle!.style.height)).toBeCloseTo(table.box.height);
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(handle!.dataset.active).toBe('true');
    const next = table.rows[1]!;
    pages.dispatchEvent(pointer('pointermove', x, next.box.y + next.box.height / 2));
    expect(furniture.firstElementChild).toBe(handle);
    expect(handle!.dataset.active).toBe('true');
    pages.dispatchEvent(pointer('pointermove', x + 20, y));
    expect(furniture.childElementCount).toBe(0);
    surface.destroy();
  });

  test('crossing dividers during selection cancels hover and leaves no delayed guide', async () => {
    const { pages, furniture, surface } = mount(TABLE);
    const table = tableOnPage(surface.layout());
    const x = table.box.x + table.columnEdges[1]!;
    const y = table.box.y + table.rows[0]!.box.height / 2;
    pages.dispatchEvent(pointer('pointermove', x, y));
    const handle = furniture.firstElementChild as HTMLElement;
    expect(handle).not.toBeNull();
    pages.dispatchEvent(pointer('pointermove', x, y, { buttons: 1 }));
    expect(furniture.childElementCount).toBe(0);
    pages.dispatchEvent(
      pointer('pointermove', x, table.rows[0]!.box.y + table.rows[0]!.box.height, { buttons: 1 })
    );
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(handle.dataset.active).toBeUndefined();
    expect(furniture.childElementCount).toBe(0);
    surface.destroy();
  });

  test('a borderless grid keeps its six CSS pixel handle at different zoom levels', () => {
    for (const scale of [0.6, 1, 4 / 3, 2]) {
      const { pages, surface, furniture } = mount(TABLE, scale);
      const table = tableOnPage(surface.layout());
      const row = table.rows[0]!;
      const move = (x: number, y: number) =>
        pages.dispatchEvent(
          pointerAtPageContent(surface, pages, 0, x, y, 'pointermove', {}, scale)
        );
      for (const side of [-1, 1]) {
        for (const edge of table.columnEdges.slice(1)) {
          const y = row.box.y + row.box.height / 2;
          move(table.box.x + edge + (side * 2) / scale, y);
          expect((furniture.firstElementChild as HTMLElement)?.style.cursor).toBe('col-resize');
          move(table.box.x + edge + (side * 4) / scale, y);
          expect(furniture.childElementCount).toBe(0);
        }
        const x = table.box.x + table.box.width / 4;
        move(x, row.box.y + row.box.height + (side * 2) / scale);
        expect((furniture.firstElementChild as HTMLElement)?.style.cursor).toBe('row-resize');
        move(x, row.box.y + row.box.height + (side * 4) / scale);
        expect(furniture.childElementCount).toBe(0);
      }
      surface.destroy();
    }
  });

  test('a printed part of the same column widens the target without showing the guide early', () => {
    // The lower cell owns a w:tcBorders (CT_TcBorders, §17.4.66) trailing
    // border (w:end, CT_Border, §17.4.12). The upper cell has none.
    const body = TABLE.replace(
      tc(p('A2'), 3000),
      '<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/><w:tcBorders>' +
        '<w:end w:val="single" w:sz="4"/></w:tcBorders></w:tcPr>' +
        p('A2') +
        '</w:tc>'
    );
    for (const scale of [0.6, 1, 4 / 3, 2]) {
      const { pages, surface, furniture, container } = mount(body, scale);
      const table = tableOnPage(surface.layout());
      const x = table.box.x + table.columnEdges[1]!;
      const move = (offset: number, rowIndex: number, target: Element = pages) => {
        const row = table.rows[rowIndex]!;
        const y = row.box.y + row.box.height / 2;
        target.dispatchEvent(
          pointerAtPageContent(surface, pages, 0, x + offset / scale, y, 'pointermove', {}, scale)
        );
        return furniture.firstElementChild as HTMLElement | null;
      };
      expect(move(4, 0)).toBeNull();
      const handle = move(0, 0)!;
      expect(handle.dataset.active).toBeUndefined();
      expect(move(0, 1)).toBe(handle);
      expect(handle.dataset.active).toBeUndefined();
      expect(handle.style.cursor).toBe('col-resize');
      expect(handle.style.width).toBe('10px');
      expect(move(4, 1)).toBe(handle);
      expect(move(6, 1)).toBeNull();
      // Row controls can overlap a printed divider when zoomed out. Another
      // surface or a toolbar outside this page stack cannot activate it.
      const controls = container.querySelector('.docx-table-select-layer')!;
      const overlap = move(0, 1, controls)!;
      expect(overlap.style.cursor).toBe('col-resize');
      expect(overlap.dataset.active).toBeUndefined();
      expect(move(0, 1, document.body)).toBeNull();
      surface.destroy();
    }
  });

  // ECMA-376 Part 1 w:gridCol (CT_TblGridCol, 17.4.16) in a fixed table
  // (w:tblLayout, CT_TblLayoutType, 17.4.52). One column starts below the resize minimum.
  test('a narrow column never pulls the guide past the pointer or against the drag', () => {
    for (const [left, right, edge, direction] of [
      [113, 1247, 1, 1],
      [1247, 113, 1, -1],
      [1247, 113, 2, 1],
    ] as const) {
      const { pages, surface, furniture } = mount(
        '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
          `<w:gridCol w:w="${left}"/><w:gridCol w:w="${right}"/></w:tblGrid>` +
          tr(tc(p('')) + tc(p(''))) +
          '</w:tbl>'
      );
      const table = tableOnPage(surface.layout());
      const x = table.box.x + table.columnEdges[edge]!;
      const y = table.rows[0]!.box.y + table.rows[0]!.box.height / 2;
      const drag = (distance: number, expected: number) => {
        pages.dispatchEvent(pointer('pointermove', x, y));
        const handle = furniture.firstElementChild!;
        expect(handle).not.toBeNull();
        handle.dispatchEvent(pointer('pointerdown', x, y));
        const preview = () =>
          parseFloat(
            furniture.querySelector<HTMLElement>('.docx-table-resize-preview')!.style.left
          );
        const start = preview();
        document.dispatchEvent(pointer('pointermove', x + distance, y, { buttons: 1 }));
        expect(preview() - start).toBeCloseTo(expected, 3);
        document.dispatchEvent(pointer('pointerup', x + distance, y));
        expect(
          tableOnPage(surface.layout()).columnEdges[edge]! - table.columnEdges[edge]!
        ).toBeCloseTo(expected, 3);
      };
      // Shrinking leaves one handle width. A short drag can still widen the cell.
      drag(-direction * 6, -direction * ((113 - 90) / 20));
      surface.undo();
      drag(direction * 6, direction * 6);
      surface.undo();
      drag(direction * 15, direction * 15);
      surface.destroy();
    }
  });

  test('a narrow fixed grid hides an immovable divider but keeps the outer edge', () => {
    // The two columns together cannot fit both minimum widths.
    const xml = TABLE.replace('<w:tbl>', '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr>')
      .replaceAll('w:w="3000"/><w:gridCol w:w="3000"', 'w:w="56"/><w:gridCol w:w="80"')
      .replaceAll('<w:tcW w:w="3000" w:type="dxa"/>', '');
    const { surface, pages, furniture } = mount(xml);
    const table = tableOnPage(surface.layout());
    const y = table.rows[0]!.box.y + table.rows[0]!.box.height / 2;
    pages.dispatchEvent(pointer('pointermove', table.box.x + table.columnEdges[1]!, y));
    expect(furniture.childElementCount).toBe(0);
    pages.dispatchEvent(pointer('pointermove', table.box.x + table.columnEdges[2]!, y));
    expect(furniture.querySelector('.docx-table-edge-handle-right')).not.toBeNull();
    document.dispatchEvent(new Event('scroll'));
    expect(furniture.childElementCount).toBe(0);
    surface.destroy();
  });

  test('a divider between two spans resizes both rows even if neither end column starts a cell', () => {
    const span = (n: number) => `<w:tc><w:tcPr><w:gridSpan w:val="${n}"/></w:tcPr><w:p/></w:tc>`;
    const { surface, pages, furniture } = mount(
      '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>' +
        '<w:gridCol w:w="1200"/><w:gridCol w:w="110"/><w:gridCol w:w="60"/><w:gridCol w:w="1500"/>' +
        '</w:tblGrid>' +
        tr(span(4)) +
        tr(span(2) + span(2)).repeat(2) +
        '</w:tbl>'
    );
    const table = tableOnPage(surface.layout());
    const x = table.box.x + table.columnEdges[2]!;
    const mid = (i: number) => table.rows[i]!.box.y + table.rows[i]!.box.height / 2;
    pages.dispatchEvent(pointer('pointermove', x, mid(0)));
    expect(furniture.childElementCount).toBe(0);
    pages.dispatchEvent(pointer('pointermove', x, table.rows[1]!.box.y));
    expect(furniture.querySelector('.docx-table-row-divider-handle')).not.toBeNull();
    pages.dispatchEvent(pointer('pointermove', x, mid(1)));
    const handle = furniture.querySelector<HTMLElement>('.docx-table-divider-handle')!;
    expect(handle).not.toBeNull();
    pages.dispatchEvent(pointer('pointermove', x, mid(2)));
    expect(furniture.firstElementChild).toBe(handle);
    handle.dispatchEvent(pointer('pointerdown', x, mid(2)));
    document.dispatchEvent(pointer('pointermove', x - 4, mid(2), { buttons: 1 }));
    document.dispatchEvent(pointer('pointerup', x - 4, mid(2)));
    const changed = tableOnPage(surface.layout());
    expect(changed.columnEdges).toEqual(
      table.columnEdges.map((edge, i) => (i === 2 ? edge - 4 : edge))
    );
    for (const i of [1, 2]) {
      expect(changed.rows[i]!.cells[0]!.box.width).toBeCloseTo(table.columnEdges[2]! - 4, 3);
    }
    const outer = table.box.x + table.columnEdges[4]!;
    pages.dispatchEvent(pointer('pointermove', outer, mid(0)));
    expect(furniture.querySelector('.docx-table-edge-handle-right')).not.toBeNull();
    surface.destroy();
  });

  test('leaving the window or losing focus clears hover but preserves a captured drag', () => {
    const { surface, pages, furniture } = mount(TABLE);
    const table = tableOnPage(surface.layout());
    const x = table.box.x + table.columnEdges.at(-1)!;
    const y = table.rows[0]!.box.y + table.rows[0]!.box.height / 2;
    const hover = () => pages.dispatchEvent(pointer('pointermove', x, y));
    hover();
    const handle = furniture.firstElementChild!;
    expect(handle).not.toBeNull();
    pages.dispatchEvent(
      pointer('pointermove', x, table.rows[1]!.box.y + table.rows[1]!.box.height / 2)
    );
    expect(furniture.firstElementChild).toBe(handle);
    document.dispatchEvent(pointer('pointerout', x, y));
    expect(furniture.childElementCount).toBe(0);
    hover();
    expect(furniture.childElementCount).toBe(1);
    window.dispatchEvent(new Event('blur'));
    expect(furniture.childElementCount).toBe(0);
    hover();
    furniture.firstElementChild!.dispatchEvent(pointer('pointerdown', x, y));
    document.dispatchEvent(pointer('pointerout', x, y));
    window.dispatchEvent(new Event('blur'));
    expect(furniture.querySelector('.docx-table-resize-preview')).not.toBeNull();
    document.dispatchEvent(pointer('pointercancel', x, y));
    surface.destroy();
  });

  test('a missing grid width prevents a column drag even when autofit paints the column', () => {
    const { surface, pages, furniture } = mount(
      TABLE.replace('<w:gridCol w:w="3000"/>', '<w:gridCol/>')
    );
    const table = tableOnPage(surface.layout());
    const x = table.box.x + table.columnEdges[1]!;
    const y = table.rows[0]!.box.y + table.rows[0]!.box.height / 2;
    pages.dispatchEvent(pointer('pointermove', x, y));
    expect(furniture.childElementCount).toBe(0);
    surface.destroy();
  });

  test('hover reveals a horizontal row resize handle and drag commits row height', () => {
    const mounted = mount(TABLE);
    const table = tableOnPage(mounted.surface.layout());
    const x = table.box.x + table.box.width / 4;
    const edgeY = table.rows[0]!.box.y + table.rows[0]!.box.height;
    mounted.pages.dispatchEvent(pointer('pointermove', x, edgeY));
    const handle = mounted.furniture.querySelector<HTMLElement>('.docx-table-row-divider-handle');
    expect(handle).not.toBeNull();
    expect(handle!.style.cursor).toBe('row-resize');
    expect(handle!.dataset.active).toBeUndefined();

    const plans: TableCommandPlan[] = [];
    const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
    mounted.surface.applyTableCommandPlan = (plan) => {
      plans.push(plan);
      return original(plan);
    };
    handle!.dispatchEvent(pointer('pointerdown', x, edgeY));
    expect(mounted.furniture.querySelector('.docx-table-resize-preview')).not.toBeNull();
    document.dispatchEvent(pointer('pointermove', x, edgeY + 12, { buttons: 1 }));
    document.dispatchEvent(pointer('pointerup', x, edgeY + 12));

    expect(plans).toHaveLength(1);
    expect(plans[0]?.ok).toBe(true);
    if (plans[0]?.ok) {
      expect(plans[0].ops[0]?.op).toBe('setTableRowHeight');
    }
    const topology = readEditableTableTopology(mounted.surface.session.part().root, table.tableId);
    expect(topology.ok).toBe(true);
    if (topology.ok) {
      const resizedRow = topology.topology.rows.find((entry) => entry.row.id === table.rows[0]!.id);
      const trHeight =
        resizedRow && wmlChildNamed(wmlChildNamed(resizedRow.row, 'trPr')!, 'trHeight');
      expect(wmlAttributeValue(trHeight!, 'hRule')).toBe('exact');
      expect(Number(wmlAttributeValue(trHeight!, 'val'))).toBeGreaterThan(0);
    }
  });

  test.each(['separate cells', 'a vertical merge'])(
    'row drags count the bottom margin once with %s',
    (shape) => {
      const merged = shape === 'a vertical merge';
      // A merged cell takes the bottom margin of the last row for its content.
      // The resized row keeps its own 120-twip margin in both cases.
      const head = merged
        ? '<w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr>' + p('Address') + '</w:tc>'
        : tc(p('Address'));
      const next = merged
        ? '<w:tc><w:tcPr><w:vMerge/><w:tcMar><w:bottom w:type="dxa" w:w="260"/></w:tcMar></w:tcPr><w:p/></w:tc>'
        : tc(p('A'));
      const mounted = mount(
        '<w:tbl><w:tblPr><w:tblCellMar><w:bottom w:type="dxa" w:w="40"/></w:tblCellMar></w:tblPr>' +
          '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
          '<w:tr><w:trPr><w:trHeight w:hRule="atLeast" w:val="720"/></w:trPr>' +
          head +
          '<w:tc><w:tcPr><w:tcMar><w:bottom w:type="dxa" w:w="120"/></w:tcMar></w:tcPr>' +
          p('Notes') +
          '</w:tc></w:tr>' +
          tr(next + tc(p('B'))) +
          '</w:tbl>'
      );
      const { surface, pages, furniture } = mounted;
      for (const distance of [9, 6, -6]) {
        const table = tableOnPage(surface.layout());
        const row = table.rows[0]!;
        const x = table.box.x + (table.box.width * 3) / 4;
        const y = row.box.y + row.box.height;
        pages.dispatchEvent(pointer('pointermove', table.box.x + table.box.width / 4, y));
        expect(furniture.querySelector('.docx-table-row-divider-handle') !== null).toBe(!merged);
        pages.dispatchEvent(pointer('pointermove', x, y));
        const handle = furniture.querySelector('.docx-table-row-divider-handle')!;
        handle.dispatchEvent(pointer('pointerdown', x, y));
        document.dispatchEvent(pointer('pointermove', x, y + distance, { buttons: 1 }));
        document.dispatchEvent(pointer('pointerup', x, y + distance));
        const resized = tableOnPage(surface.layout()).rows[0]!;
        expect(resized.box.height - row.box.height).toBeCloseTo(distance, 3);
      }
      surface.destroy();
    }
  );

  test('converting an automatic row to an exact height counts its closing border once', () => {
    const { surface, pages, furniture } = mount(
      '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>' +
        '<w:tr><w:tc><w:tcPr><w:tcBorders><w:bottom w:val="single" w:sz="12"/></w:tcBorders>' +
        '<w:tcMar><w:bottom w:type="dxa" w:w="100"/></w:tcMar></w:tcPr>' +
        p('Notes') +
        '</w:tc></w:tr></w:tbl>'
    );
    for (const distance of [6, 4, -5]) {
      const row = tableOnPage(surface.layout()).rows[0]!;
      const x = row.box.x + row.box.width / 2;
      const y = row.box.y + row.box.height;
      pages.dispatchEvent(pointer('pointermove', x, y));
      const handle = furniture.querySelector('.docx-table-row-divider-handle')!;
      handle.dispatchEvent(pointer('pointerdown', x, y));
      document.dispatchEvent(pointer('pointermove', x, y + distance, { buttons: 1 }));
      document.dispatchEvent(pointer('pointerup', x, y + distance));
      const resized = tableOnPage(surface.layout()).rows[0]!;
      expect(resized.box.height - row.box.height).toBeCloseTo(distance, 1);
    }
    surface.destroy();
  });

  test('a row dragged above its own top keeps a minimum height and can be dragged back', () => {
    const mounted = mount(TABLE);
    const rowHeightTwips = (rowId: string): number => {
      const topology = readEditableTableTopology(
        mounted.surface.session.part().root,
        tableOnPage(mounted.surface.layout()).tableId
      );
      if (!topology.ok) throw new Error('no topology');
      const row = topology.topology.rows.find((entry) => entry.row.id === rowId)!.row;
      return Number(
        wmlAttributeValue(wmlChildNamed(wmlChildNamed(row, 'trPr')!, 'trHeight')!, 'val')
      );
    };
    const drag = (fromY: number, toY: number, x: number): void => {
      mounted.pages.dispatchEvent(pointer('pointermove', x, fromY));
      const handle = mounted.furniture.querySelector<HTMLElement>('.docx-table-row-divider-handle');
      expect(handle).not.toBeNull();
      handle!.dispatchEvent(pointer('pointerdown', x, fromY));
      document.dispatchEvent(pointer('pointermove', x, toY, { buttons: 1 }));
      document.dispatchEvent(pointer('pointerup', x, toY));
    };
    const before = tableOnPage(mounted.surface.layout());
    const rowId = before.rows[1]!.id;
    const x = before.box.x + before.box.width / 4;
    const bottom = before.rows[1]!.box.y + before.rows[1]!.box.height;
    // Far past the row's own top: the commit stops at the minimum, not at 1pt.
    drag(bottom, bottom - 200, x);
    expect(rowHeightTwips(rowId)).toBe(MIN_TABLE_ROW_HEIGHT_TWIPS);

    // The shrunken row still owns a band above its bottom divider, so it drags back out.
    const shrunk = tableOnPage(mounted.surface.layout()).rows.find((row) => row.id === rowId)!;
    const shrunkBottom = shrunk.box.y + shrunk.box.height;
    drag(shrunkBottom - 2, shrunkBottom + 20, x);
    expect(rowHeightTwips(rowId)).toBeGreaterThan(MIN_TABLE_ROW_HEIGHT_TWIPS);
  });

  test('dragging a row shorter than the minimum upward never makes it taller', () => {
    const spacer =
      '<w:tr><w:trPr><w:trHeight w:val="100" w:hRule="exact"/></w:trPr>' +
      `${tc(p(''), 3000)}${tc(p(''), 3000)}</w:tr>`;
    const mounted = mount(
      '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
        `${tr(tc(p('A1'), 3000) + tc(p('B1'), 3000))}${spacer}` +
        `${tr(tc(p('A3'), 3000) + tc(p('B3'), 3000))}</w:tbl>`
    );
    const table = tableOnPage(mounted.surface.layout());
    const row = table.rows[1]!;
    const x = table.box.x + table.box.width / 4;
    const bottom = row.box.y + row.box.height;
    // Grab the bottom of the spacer, outside the previous divider's hit area.
    mounted.pages.dispatchEvent(pointer('pointermove', x, bottom - 0.5));
    const handle = mounted.furniture.querySelector<HTMLElement>('.docx-table-row-divider-handle');
    expect(handle).not.toBeNull();
    handle!.dispatchEvent(pointer('pointerdown', x, bottom - 0.5));
    document.dispatchEvent(pointer('pointermove', x, bottom - 2.5, { buttons: 1 }));
    document.dispatchEvent(pointer('pointerup', x, bottom - 2.5));
    const topology = readEditableTableTopology(mounted.surface.session.part().root, table.tableId);
    if (!topology.ok) throw new Error('no topology');
    const resized = topology.topology.rows.find((entry) => entry.row.id === row.id)!.row;
    const height = Number(
      wmlAttributeValue(wmlChildNamed(wmlChildNamed(resized, 'trPr')!, 'trHeight')!, 'val')
    );
    // The spacer itself was dragged, and it did not grow past its own height.
    expect(resized.id).toBe(row.id);
    expect(height).toBeLessThanOrEqual(100);
  });

  test('a body divider resizes columns below a horizontally merged header', () => {
    const xml = TABLE.replace(
      '<w:tr>',
      '<w:tr><w:trPr><w:tblHeader/></w:trPr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>' +
        p('Heading') +
        '</w:tc></w:tr><w:tr>'
    );
    const mounted = mount(xml);
    const table = tableOnPage(mounted.surface.layout());
    const row = table.rows[1]!;
    const x = table.box.x + table.columnEdges[1]!;
    const y = row.box.y + row.box.height / 2;
    mounted.pages.dispatchEvent(pointer('pointermove', x, y));
    const handle = mounted.furniture.querySelector<HTMLElement>('.docx-table-divider-handle');
    expect(handle).not.toBeNull();
    handle!.dispatchEvent(pointer('pointerdown', x, y));
    document.dispatchEvent(pointer('pointermove', x + 12, y, { buttons: 1 }));
    document.dispatchEvent(pointer('pointerup', x + 12, y));
    const changed = tableOnPage(mounted.surface.layout());
    expect(changed.columnEdges[1]).toBeCloseTo(table.columnEdges[1]! + 12, 4);
    expect(changed.rows[0]!.cells[0]!.box.width).toBeCloseTo(table.rows[0]!.cells[0]!.box.width, 4);
    mounted.surface.destroy();
  });

  test('resize drag shows preview and commits once on pointerup', async () => {
    const mounted = mount(TABLE);
    const layout = mounted.surface.layout();
    const table = tableOnPage(layout);
    const edgeX = table.box.x + table.columnEdges[1]!;
    const y = table.box.y + table.rows[0]!.box.height / 2;
    const handle = await revealDividerAt(mounted, 0, edgeX, y);
    const plans: TableCommandPlan[] = [];
    const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
    mounted.surface.applyTableCommandPlan = (plan) => {
      plans.push(plan);
      return original(plan);
    };
    handle.dispatchEvent(pointer('pointerdown', edgeX, y));
    document.dispatchEvent(pointer('pointermove', edgeX + 12, y, { buttons: 1 }));
    expect(mounted.furniture.querySelector('.docx-table-resize-preview')).not.toBeNull();
    document.dispatchEvent(pointer('pointerup', edgeX + 12, y));
    expect(plans.length).toBe(1);
    expect(mounted.furniture.querySelector('.docx-table-resize-preview')).toBeNull();
  });

  test('pointer-up without movement is a no-op', async () => {
    const mounted = mount(TABLE);
    const layout = mounted.surface.layout();
    const table = tableOnPage(layout);
    const edgeX = table.box.x + table.columnEdges[1]!;
    const y = table.box.y + table.rows[0]!.box.height / 2;
    const handle = await revealDividerAt(mounted, 0, edgeX, y);
    let commits = 0;
    const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
    mounted.surface.applyTableCommandPlan = (plan) => {
      commits += 1;
      return original(plan);
    };
    handle.dispatchEvent(pointer('pointerdown', edgeX, y));
    document.dispatchEvent(pointer('pointerup', edgeX, y));
    expect(commits).toBe(0);
    mounted.pages.dispatchEvent(pointer('pointermove', edgeX, y));
    expect(mounted.furniture.querySelector('.docx-table-divider-handle')).not.toBeNull();
  });

  test('Escape and pointercancel cancel resize without commit', async () => {
    const mounted = mount(TABLE);
    const layout = mounted.surface.layout();
    const table = tableOnPage(layout);
    const edgeX = table.box.x + table.columnEdges[1]!;
    const y = table.box.y + 20;
    const handle = await revealDividerAt(mounted, 0, edgeX, y);
    let commits = 0;
    const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
    mounted.surface.applyTableCommandPlan = (plan) => {
      commits += 1;
      return original(plan);
    };
    handle.dispatchEvent(pointer('pointerdown', edgeX, y));
    document.dispatchEvent(pointer('pointermove', edgeX + 20, y, { buttons: 1 }));
    mounted.pages.blur();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(mounted.furniture.querySelector('.docx-table-resize-preview')).toBeNull();
    document.dispatchEvent(pointer('pointerup', edgeX + 20, y));
    expect(commits).toBe(0);
    expect(mounted.furniture.querySelector('.docx-table-resize-preview')).toBeNull();

    const handle2 = await revealDividerAt(mounted, 0, edgeX, y);
    handle2.dispatchEvent(pointer('pointerdown', edgeX, y));
    document.dispatchEvent(pointer('pointermove', edgeX + 10, y, { buttons: 1 }));
    document.dispatchEvent(pointer('pointercancel', edgeX + 10, y));
    document.dispatchEvent(pointer('pointerup', edgeX + 10, y));
    expect(commits).toBe(0);
  });

  test('right-edge resize commits against captured target', async () => {
    const mounted = mount(TABLE);
    const layout = mounted.surface.layout();
    const table = tableOnPage(layout);
    const edgeX = table.box.x + table.columnEdges.at(-1)!;
    const y = table.box.y + table.rows[0]!.box.height / 2;
    mounted.pages.dispatchEvent(pointer('pointermove', edgeX, y));
    await new Promise((resolve) => setTimeout(resolve, 200));
    mounted.pages.dispatchEvent(pointer('pointermove', edgeX, y));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const handle = mounted.furniture.querySelector<HTMLElement>('.docx-table-edge-handle-right');
    expect(handle).not.toBeNull();
    const plans: TableCommandPlan[] = [];
    const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
    mounted.surface.applyTableCommandPlan = (plan) => {
      plans.push(plan);
      return original(plan);
    };
    handle!.dispatchEvent(pointer('pointerdown', edgeX, y));
    document.dispatchEvent(pointer('pointermove', edgeX + 8, y, { buttons: 1 }));
    document.dispatchEvent(pointer('pointerup', edgeX + 8, y));
    expect(plans.length).toBe(1);
    expect(plans[0]?.ok).toBe(true);
    if (plans[0]?.ok) {
      expect(JSON.stringify(plans[0].ops)).toContain('setTableRightEdgeWidth');
    }
  });

  test('resize suppresses insertion controls', async () => {
    const mounted = mount(TABLE);
    const layout = mounted.surface.layout();
    const table = tableOnPage(layout);
    const edgeX = table.box.x + table.columnEdges[1]!;
    const y = table.box.y + 10;
    const handle = await revealDividerAt(mounted, 0, edgeX, y);
    handle.dispatchEvent(pointer('pointerdown', edgeX, y, { buttons: 1 }));
    document.dispatchEvent(pointer('pointermove', edgeX + 5, y, { buttons: 1 }));
    expect(mounted.furniture.querySelector('.docx-table-insert-row')).toBeNull();
    expect(mounted.furniture.querySelector('.docx-table-insert-column')).toBeNull();
  });

  test('viewing mode refuses furniture interaction and cancels in-progress drag', async () => {
    const mounted = mount(TABLE);
    const layout = mounted.surface.layout();
    const table = tableOnPage(layout);
    const edgeX = table.box.x + table.columnEdges[1]!;
    const y = table.box.y + 20;
    const handle = await revealDividerAt(mounted, 0, edgeX, y);
    let commits = 0;
    const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
    mounted.surface.applyTableCommandPlan = (plan) => {
      commits += 1;
      return original(plan);
    };
    handle.dispatchEvent(pointer('pointerdown', edgeX, y));
    document.dispatchEvent(pointer('pointermove', edgeX + 12, y, { buttons: 1 }));
    mounted.surface.setEditingMode('view');
    document.dispatchEvent(pointer('pointerup', edgeX + 12, y));
    expect(commits).toBe(0);
    expect(mounted.furniture.querySelector('.docx-table-divider-handle')).toBeNull();
    mounted.pages.dispatchEvent(pointer('pointermove', edgeX, y));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(mounted.furniture.querySelector('.docx-table-divider-handle')).toBeNull();
  });

  test('nested divider resize at painted page-content coordinates targets inner table', async () => {
    const mounted = mount(NESTED_INDENTED);
    mounted.pages.focus();
    const layout = mounted.surface.layout();
    const inner = innerTableOnPage(layout);
    const outer = tableOnPage(layout);
    expect(inner.box.x).toBeGreaterThan(outer.box.x);
    const edgeX = inner.box.x + inner.columnEdges[1]!;
    const y = inner.rows[0]!.box.y + inner.rows[0]!.box.height / 2;
    const handle = await revealDividerAt(mounted, 0, edgeX, y);
    const plans: TableCommandPlan[] = [];
    const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
    mounted.surface.applyTableCommandPlan = (plan) => {
      plans.push(plan);
      return original(plan);
    };
    handle.dispatchEvent(
      pointerAtPageContent(mounted.surface, mounted.pages, 0, edgeX, y, 'pointerdown')
    );
    document.dispatchEvent(
      pointerAtPageContent(mounted.surface, mounted.pages, 0, edgeX + 10, y, 'pointermove', {
        buttons: 1,
      })
    );
    document.dispatchEvent(
      pointerAtPageContent(mounted.surface, mounted.pages, 0, edgeX + 10, y, 'pointerup')
    );
    expect(plans.length).toBe(1);
    expect(planTargetTableId(plans[0]!)).toBe(inner.tableId);
  });

  test('nested divider resize at 125% mount scale targets inner table', async () => {
    const scale = 1.25 * (96 / 72);
    const mounted = mount(NESTED_INDENTED, scale);
    mounted.pages.focus();
    const layout = mounted.surface.layout();
    const inner = innerTableOnPage(layout);
    const edgeX = inner.box.x + inner.columnEdges[1]!;
    const y = inner.rows[0]!.box.y + inner.rows[0]!.box.height / 2;
    const handle = await revealDividerAt(mounted, 0, edgeX, y, scale);
    const plans: TableCommandPlan[] = [];
    const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
    mounted.surface.applyTableCommandPlan = (plan) => {
      plans.push(plan);
      return original(plan);
    };
    handle.dispatchEvent(
      pointerAtPageContent(mounted.surface, mounted.pages, 0, edgeX, y, 'pointerdown', {}, scale)
    );
    document.dispatchEvent(
      pointerAtPageContent(
        mounted.surface,
        mounted.pages,
        0,
        edgeX + 10,
        y,
        'pointermove',
        { buttons: 1 },
        scale
      )
    );
    document.dispatchEvent(
      pointerAtPageContent(mounted.surface, mounted.pages, 0, edgeX + 10, y, 'pointerup', {}, scale)
    );
    expect(plans.length).toBe(1);
    expect(planTargetTableId(plans[0]!)).toBe(inner.tableId);
    mounted.surface.destroy();
  });

  test('nested right-edge resize at painted coordinates targets inner table', async () => {
    const mounted = mount(NESTED_INDENTED);
    const layout = mounted.surface.layout();
    const inner = innerTableOnPage(layout);
    const edgeX = inner.box.x + inner.columnEdges.at(-1)!;
    const y = inner.rows[0]!.box.y + inner.rows[0]!.box.height / 2;
    mounted.pages.dispatchEvent(pointerAtPageContent(mounted.surface, mounted.pages, 0, edgeX, y));
    await new Promise((resolve) => setTimeout(resolve, 200));
    mounted.pages.dispatchEvent(pointerAtPageContent(mounted.surface, mounted.pages, 0, edgeX, y));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const handle = mounted.furniture.querySelector<HTMLElement>('.docx-table-edge-handle-right');
    expect(handle).not.toBeNull();
    const plans: TableCommandPlan[] = [];
    const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
    mounted.surface.applyTableCommandPlan = (plan) => {
      plans.push(plan);
      return original(plan);
    };
    handle!.dispatchEvent(
      pointerAtPageContent(mounted.surface, mounted.pages, 0, edgeX, y, 'pointerdown')
    );
    document.dispatchEvent(
      pointerAtPageContent(mounted.surface, mounted.pages, 0, edgeX + 8, y, 'pointermove', {
        buttons: 1,
      })
    );
    document.dispatchEvent(
      pointerAtPageContent(mounted.surface, mounted.pages, 0, edgeX + 8, y, 'pointerup')
    );
    expect(plans.length).toBe(1);
    expect(planTargetTableId(plans[0]!)).toBe(inner.tableId);
  });

  test('resize commit refuses stale captured sourceRevision after store advances', async () => {
    const mounted = mount(TABLE);
    const layout = mounted.surface.layout();
    const layoutRevision = layout.revision;
    const table = tableOnPage(layout);
    const edgeX = table.box.x + table.columnEdges[1]!;
    const y = table.box.y + table.rows[0]!.box.height / 2;
    const handle = await revealDividerAt(mounted, 0, edgeX, y);
    const plans: TableCommandPlan[] = [];
    const original = mounted.surface.applyTableCommandPlan.bind(mounted.surface);
    mounted.surface.applyTableCommandPlan = (plan) => {
      plans.push(plan);
      return original(plan);
    };
    handle.dispatchEvent(pointer('pointerdown', edgeX, y));
    mounted.surface.type('x');
    document.dispatchEvent(pointer('pointermove', edgeX + 10, y, { buttons: 1 }));
    document.dispatchEvent(pointer('pointerup', edgeX + 10, y));
    expect(plans.length).toBe(1);
    expect(plans[0]?.ok).toBe(false);
    expect(plans[0]?.reason).toContain('stale');
    expect(layoutRevision).toBeLessThan(mounted.surface.layout().revision);
  });

  test('relayout refreshes hover furniture for the same canonical target', async () => {
    const mounted = mount(TABLE);
    const layout = mounted.surface.layout();
    const table = tableOnPage(layout);
    const edgeX = table.box.x + table.columnEdges[1]!;
    const y = table.rows[0]!.box.y + table.rows[0]!.box.height / 2;
    const handle = await revealDividerAt(mounted, 0, edgeX, y);
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(handle.dataset.active).toBe('true');
    const revisionBefore = layout.revision;
    mounted.surface.type('x');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(mounted.surface.layout().revision).toBeGreaterThan(revisionBefore);
    expect(mounted.furniture.firstElementChild).toBe(handle);
    expect(handle.dataset.active).toBe('true');
    expect(mounted.furniture.querySelector('.docx-table-divider-handle')).not.toBeNull();
    mounted.pages.dispatchEvent(pointerAtPageContent(mounted.surface, mounted.pages, 0, edgeX, y));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mounted.furniture.querySelector('.docx-table-divider-handle')).not.toBeNull();
  });

  test('destroy removes furniture and listeners', () => {
    const mounted = mount(TABLE);
    mounted.surface.destroy();
    expect(mounted.container.querySelector('.docx-table-furniture')).toBeNull();
  });

  test('pointer capture keeps drag active off-table via the capturing handle', async () => {
    const mounted = mount(TABLE);
    const layout = mounted.surface.layout();
    const table = tableOnPage(layout);
    const edgeX = table.box.x + table.columnEdges[1]!;
    const y = table.box.y + 20;
    const handle = await revealDividerAt(mounted, 0, edgeX, y);
    handle.dispatchEvent(pointer('pointerdown', edgeX, y));
    expect(handle.hasPointerCapture(1)).toBe(true);
    document.dispatchEvent(pointer('pointermove', edgeX + 30, y, { buttons: 1 }));
    expect(handle.hasPointerCapture(1)).toBe(true);
    expect(mounted.furniture.querySelector('.docx-table-resize-preview')).not.toBeNull();
    document.dispatchEvent(pointer('pointerup', edgeX + 30, y));
    expect(handle.hasPointerCapture(1)).toBe(false);
  });

  test('zoom != 1 still resolves divider hover', async () => {
    const mounted = mount(TABLE, 1.5);
    const layout = mounted.surface.layout();
    const table = tableOnPage(layout);
    const edgeX = table.box.x + table.columnEdges[1]!;
    const y = table.box.y + table.rows[0]!.box.height / 2;
    mounted.pages.dispatchEvent(
      pointer('pointermove', edgeX, y, {
        clientX: 100 + (MARGIN + edgeX) * 1.5,
        clientY: 50 + (MARGIN + y) * 1.5,
      })
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    mounted.pages.dispatchEvent(
      pointer('pointermove', edgeX, y, {
        clientX: 100 + (MARGIN + edgeX) * 1.5,
        clientY: 50 + (MARGIN + y) * 1.5,
      })
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(mounted.furniture.querySelector('.docx-table-divider-handle')).not.toBeNull();
  });
});
