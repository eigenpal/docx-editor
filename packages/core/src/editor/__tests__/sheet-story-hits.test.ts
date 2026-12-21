import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import type { PageRecord } from '../../layout/semantic-records.ts';
import {
  findNoteAtPagePoint,
  findStoryAtPagePoint,
  findEmptyFurnitureBandAtPagePoint,
  pagePointAt,
} from '../surface-scope.ts';
import { expect, test } from 'bun:test';
import { createDocxEditor } from '../docx-editor.ts';
import { docx, openLayout } from './paginated-surface-fixtures.ts';

// ECMA-376 Part 1, w:p (CT_P, §17.3.1.22), w:pageBreakBefore (CT_OnOff, §17.3.1.23),
// w:r (CT_R, §17.3.2.25), and w:t (CT_Text, §17.3.3.31).
function pages(count: number) {
  return docx(
    Array.from(
      { length: count },
      (_, i) =>
        '<w:p>' +
        (i ? '<w:pPr><w:pageBreakBefore/></w:pPr>' : '') +
        '<w:r><w:t>row' +
        i +
        '</w:t></w:r></w:p>'
    ).join('')
  );
}

test('a late pointer press does not inspect note or header and footer stories on other sheets', () => {
  const container = document.body.appendChild(document.createElement('div'));
  const editor = createDocxEditor({ container, fonts: [], document: pages(128) });
  const restore: (() => void)[] = [];
  try {
    const surface = editor.surface!;
    const layer = container.querySelector<HTMLElement>('.docx-pages')!;
    const layout = surface.layout();
    expect(layout.pages).toHaveLength(128);
    const target = layout.pages[127]!;
    const fragment = target.fragments[0]!;
    const id = surface.session.paragraphIds()[127]!;
    const rect = layer.getBoundingClientRect();
    const event = {
      bubbles: true,
      cancelable: true,
      button: 0,
      pointerId: 2,
      pointerType: 'mouse',
      clientX: rect.left + ((target.contentBox.x + 1) * 96) / 72,
      clientY:
        rect.top + ((target.contentBox.y + fragment.box.y + fragment.box.height / 2) * 96) / 72,
    };
    // Keep page identity and count story accesses separately from page-top searches.
    const counts = { header: 0, footer: 0, footnotes: 0, endnotes: 0 };
    for (const page of layout.pages.slice(0, -1)) {
      for (const key of ['header', 'footer', 'footnotes', 'endnotes'] as const) {
        const original = Object.getOwnPropertyDescriptor(page, key);
        const value = page[key];
        Object.defineProperty(page, key, {
          configurable: true,
          enumerable: original?.enumerable,
          get() {
            counts[key]++;
            return value;
          },
        });
        restore.push(() => {
          if (original) Object.defineProperty(page, key, original);
          else Reflect.deleteProperty(page, key);
        });
      }
    }
    layer.dispatchEvent(new PointerEvent('pointerdown', event));
    const press = { ...counts };
    document.dispatchEvent(new PointerEvent('pointerup', event));
    expect(surface.state().selection.head).toMatchObject({ paragraphId: id, offset: 0 });
    expect(press).toEqual({ header: 0, footer: 0, footnotes: 0, endnotes: 0 });
  } finally {
    for (const reset of restore) reset();
    editor.destroy();
    container.remove();
  }
});

// w:pgSz (CT_PageSz, §17.6.13) and w:pgMar (CT_PageMar, §17.6.11).
// Model a centered sheet with a clipped story on the previous sheet.
// Both sheets use absolute y coordinates. The page origin offsets only x.
test('a centered sheet owns the visible area and excludes the gutter and clipped stories', () => {
  const { layout } = openLayout(pages(2));
  const first = layout.pages[0]!;
  const second = layout.pages[1]!;
  const { x, y, width, height } = second.box;
  const left = second.contentBox.x;
  const offset = 125.5;
  const header = (page: PageRecord, top: number, length: number) => ({
    ...page,
    header: {
      kind: 'header' as const,
      variant: 'default' as const,
      partName: 'header.xml',
      box: { x: left, y: top, width: second.contentBox.width, height: length },
      fragments: [],
    },
  });
  const overflowing = header(first, first.box.y, y + 100 - first.box.y);
  const target = header(second, y + 12, 24);
  const visible = { ...layout, pages: [overflowing, target] };
  const look = (x: number, y: number) =>
    pagePointAt(visible, { x, y }, (index) => (index === 1 ? offset : 0));
  const at = (top: number) => look(left + offset + 8, top);
  expect(findStoryAtPagePoint(at(y + 20))).toMatchObject({
    pageIndex: 1,
    kind: 'header',
    local: { x: 8, y: 8 },
  });
  expect(findStoryAtPagePoint(at(y))).toMatchObject({ pageIndex: 1, local: { x: 8, y: -12 } });
  expect(findEmptyFurnitureBandAtPagePoint(at(y + height - 1))).toEqual({
    pageIndex: 1,
    kind: 'footer',
  });
  expect(findStoryAtPagePoint(at(y + height - 1))).toBeNull();
  expect(at(y + height)).toBeNull();
  expect(at(first.box.y + first.box.height)).toBeNull();
  expect(look(x + offset - 0.01, y)).toBeNull();
  expect(look(x + width + offset, y)).toBeNull();
  expect(look(x + offset, y)?.page).toBe(target);
  expect(pagePointAt({ ...visible, pages: [] }, { x: 0, y: 0 }, () => 0)).toBeNull();
});

// Footnote and endnote stories (CT_FtnEdn, §§17.11.10 and 17.11.2) can
// share a page. Each continuation has its own box and local origin.
for (const kind of ['footnote', 'endnote'] as const) {
  test(kind + ' presses keep the current continuation even when a previous box overflows', () => {
    const { layout } = openLayout(pages(2));
    const first = layout.pages[0]!;
    const second = layout.pages[1]!;
    const { x, y } = second.contentBox;
    const box = { x, y, width: 120, height: 30 };
    function on(page: PageRecord, continuation: boolean): PageRecord {
      const area = {
        kind: kind === 'footnote' ? ('footnotes' as const) : ('endnotes' as const),
        placement: 'pageBottom' as const,
        box,
        notes: [
          {
            noteKind: kind,
            noteId: 7,
            scopeId: kind + ':7',
            mark: null,
            box,
            fragments: page.fragments,
            ...(continuation ? { continuation: true as const } : {}),
          },
        ],
      };
      return kind === 'footnote' ? { ...page, footnotes: area } : { ...page, endnotes: area };
    }
    const visible = { ...layout, pages: [on(first, false), on(second, true)] };
    const hit = (dx: number, dy: number) =>
      findNoteAtPagePoint(pagePointAt(visible, { x: x + 23 + dx, y: y + dy }, () => 23));
    const note = hit(9, 12);
    expect(note).toMatchObject({ pageIndex: 1, scopeId: kind + ':7', local: { x: 9, y: 12 } });
    expect(note?.fragments).toBe(second.fragments);
    expect(hit(0, 0)?.pageIndex).toBe(1);
    expect(hit(120, 12)).toBeNull();
    expect(hit(9, 30)).toBeNull();
  });
}
