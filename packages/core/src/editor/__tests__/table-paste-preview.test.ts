import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();
import { expect, test } from 'bun:test';
import { docx } from './paginated-surface-fixtures.ts';
import { mountPaginatedSurface } from '../paginated-surface.ts';
import { setDeferredLayoutForTest } from '../surface-deferred-layout.ts';
import { tablePreviewPages } from '../surface-table-preview.ts';
import type { PageRecord } from '../../layout/semantic-records.ts';

function open(bytes: Uint8Array) {
  const container = document.createElement('div');
  document.body.append(container);
  const mounted = mountPaginatedSurface(container, bytes);
  if (!mounted.ok) throw new Error(mounted.reason);
  return {
    surface: mounted.surface,
    pending: () => container.hasAttribute('data-docx-layout-pending'),
    dispose() {
      mounted.surface.destroy();
      container.remove();
    },
  };
}

function rows(pages: readonly PageRecord[]) {
  return pages.flatMap((page) =>
    page.fragments.flatMap((block) =>
      block.kind === 'table'
        ? block.rows
            .filter((row) => !row.isContinuation && !row.isHeaderRepeat)
            .map((row) => row.rowIndex)
        : []
    )
  );
}

test('a large cell paste shows the end before the entire table settles', async () => {
  const items = Array.from(
    { length: 720 },
    (_, i) =>
      `<w:tr>${i === 0 ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}<w:tc><w:tcPr><w:tcW w:w="1440" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Item ${i}</w:t></w:r></w:p></w:tc></w:tr>`
  );
  const input = docx(
    '<w:tbl><w:tblPr><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="1440"/></w:tblGrid>' +
      items.join('') +
      '</w:tbl><w:p/><w:sectPr/>'
  );
  const restore = setDeferredLayoutForTest(2, 0);
  const view = open(input);
  try {
    const { surface } = view;
    const original = surface.layout().pages;
    const paragraphId = surface.session.paragraphIds()[10]!;
    const position = { paragraphId, offset: 0 };
    surface.setSelection({ head: position, anchor: position });
    const inserted = 'long paste '.repeat(1200);
    surface.type(inserted);
    const interim = surface.layout().pages;
    expect(interim.length).toBeGreaterThan(original.length + 8);
    expect(view.pending()).toBe(true);
    expect(rows(interim)).toEqual(rows(original));
    const fragments = interim.flatMap((page) => page.fragments.filter((f) => f.kind === 'table'));
    expect(fragments.map((f) => f.fragmentIndex)).toEqual(fragments.map((_, i) => i));
    expect(fragments.map((f) => f.id)).toEqual(fragments.map((f, i) => `${f.tableId}#f${i}`));
    const occurrences = fragments.flatMap((f) =>
      f.rows
        .filter((r) => r.isHeaderRepeat)
        .flatMap((r) =>
          r.cells.flatMap((c) =>
            c.blocks.flatMap((b) => (b.kind === 'paragraph' ? b.lines.map((line) => line.id) : []))
          )
        )
    );
    expect(occurrences.length).toBeGreaterThan(8);
    expect(new Set(occurrences).size).toBe(occurrences.length);
    const caret = { paragraphId, offset: inserted.length };
    const leading = interim.slice(0, interim.length - original.length + 2);
    expect(
      tablePreviewPages(original, leading, 2, { head: caret, anchor: position })
    ).toBeUndefined();
    expect(
      tablePreviewPages(original, leading, 2, { head: position, anchor: position })
    ).toBeUndefined();
    const controlled = [...original];
    const control = {
      id: 'control',
      controlType: 'plainText',
      lock: 'unlocked',
      effectiveLock: 'unlocked',
      placeholder: false,
      bound: false,
      nestingDepth: 0,
      level: 'inline',
      fragments: [{ pageIndex: 2, box: { x: 1, y: 2, width: 40, height: 12 } }],
    } as const;
    controlled[2] = { ...controlled[2]!, contentControls: [control] };
    const moved = tablePreviewPages(controlled, leading, 2, { head: caret, anchor: caret });
    expect(moved?.[leading.length]?.contentControls?.[0]?.fragments).toEqual([
      { pageIndex: leading.length, box: control.fragments[0].box },
    ]);
    expect(control.fragments[0].pageIndex).toBe(2);
    surface.type('q');
    const cold = open(surface.session.save());
    try {
      const until = Date.now() + 5000;
      while (view.pending() && Date.now() < until)
        await new Promise((resolve) => setTimeout(resolve, 5));
      expect(view.pending()).toBe(false);
      const geometry = (pages: readonly PageRecord[]) =>
        pages.map((page) =>
          page.fragments.flatMap((block) =>
            block.kind === 'table'
              ? block.rows.map((row) => [row.rowIndex, row.isContinuation, row.box])
              : []
          )
        );
      expect(geometry(surface.layout().pages)).toEqual(geometry(cold.surface.layout().pages));
      expect(surface.session.bodyText()).toContain(inserted + 'qItem 10');
    } finally {
      cold.dispose();
    }
  } finally {
    view.dispose();
    restore();
  }
}, 15000);
