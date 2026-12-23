// A zoom moves every divider under a resting pointer, so the hover handle must not stay behind.
import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterEach, expect, test } from 'bun:test';
import { createDocxEditor } from '../docx-editor.ts';
import { docx, paragraph } from './paginated-surface-fixtures.ts';

const PX_PER_PT = 96 / 72;
const HANDLE = '.docx-table-divider-handle';
const editors: ReturnType<typeof createDocxEditor>[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

function mount() {
  const cell = '<w:tc>' + paragraph('cell') + '</w:tc>';
  const container = document.body.appendChild(document.createElement('div'));
  // A w:tbl (CT_Tbl, ECMA-376 Part 1 17.4.37) with two w:gridCol (CT_TblGridCol, 17.4.16).
  const editor = createDocxEditor({
    container,
    document: docx(
      '<w:tbl><w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>' +
        cell.repeat(2) +
        '</w:tr></w:tbl><w:p/>'
    ),
    mode: 'edit',
    fonts: [],
  });
  editors.push(editor);
  const table = () => {
    const page = editor.surface!.layout().pages[0]!;
    const grid = page.fragments.find((fragment) => fragment.kind === 'table');
    if (grid?.kind !== 'table') throw new Error('Expected a table');
    return { page, grid };
  };
  const hover = (zoom: number) => {
    const { page, grid } = table();
    const scale = zoom * PX_PER_PT;
    container.querySelector('.docx-pages')!.dispatchEvent(
      new PointerEvent('pointermove', {
        bubbles: true,
        pointerId: 1,
        pointerType: 'mouse',
        clientX: (page.contentBox.x + grid.box.x + grid.columnEdges[1]!) * scale,
        clientY: (page.contentBox.y + grid.box.y + grid.rows[0]!.box.height / 2) * scale,
      })
    );
    return container.querySelector<HTMLElement>(HANDLE);
  };
  return { editor, container, table, hover };
}

test('a zoom removes the resize handle until the pointer moves again', () => {
  const { editor, container, table, hover } = mount();
  const edges = table().grid.columnEdges;
  const handle = hover(1);
  expect(handle).not.toBeNull();
  const left = Number.parseFloat(handle!.style.left);

  expect(editor.setZoom(1.5).ok).toBe(true);
  expect(container.querySelector(HANDLE)).toBeNull();
  expect(table().grid.columnEdges).toEqual(edges);

  const moved = hover(1.5);
  expect(moved).not.toBeNull();
  // The handle keeps its width in pixels, so its center moves in proportion to the zoom.
  const half = Number.parseFloat(moved!.style.width) / 2;
  expect(Number.parseFloat(moved!.style.left) + half).toBeCloseTo((left + half) * 1.5, 3);
});

test('an edit at the same zoom keeps the resize handle', () => {
  const { editor, container, hover } = mount();
  expect(hover(1)).not.toBeNull();
  // Type below the table, so the divider keeps its place.
  const paragraphId = editor.surface!.session.paragraphIds().at(-1)!;
  const caret = { paragraphId, offset: 0 };
  editor.surface!.setSelection({ anchor: caret, head: caret });
  editor.surface!.type('x');
  expect(container.querySelector(HANDLE)).not.toBeNull();
});
