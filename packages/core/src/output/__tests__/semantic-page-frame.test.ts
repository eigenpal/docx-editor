import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { expect, test } from 'bun:test';
import { readOoxmlPart } from '@docx-editor.dev/core/store';
import { createFixedMeasurer, layoutSemanticDocument } from '@docx-editor.dev/core/layout';
import { discardRetainedPaintOf, paintSemanticLayout } from '../semantic-paint.ts';

if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

function pages(prefix = '') {
  const body = '<w:p><w:r><w:t>Row</w:t><w:br w:type="page"/></w:r></w:p>'.repeat(prefix ? 6 : 4);
  const read = readOoxmlPart(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${prefix}${body}</w:body></w:document>`,
    { name: '/word/document.xml', contentType: 'application/xml' }
  );
  if (!read.ok) throw new Error(read.reason);
  return layoutSemanticDocument(read.part, 0, { measurer: createFixedMeasurer() });
}

test('a virtual page keeps its element across zoom, geometry, and accessibility changes', () => {
  const container = document.createElement('div');
  const layout = pages();
  const options = { materialize: new Set([0]), scale: 1.25, ariaHidden: true };
  paintSemanticLayout(container, layout, { ...options, scale: 1 });
  const shell = container.children[1] as HTMLElement;
  const moved = {
    ...layout,
    pages: layout.pages.map((page) => ({
      ...page,
      box: { ...page.box, x: 2, y: page.index * 600, width: 400, height: 588 },
    })),
  };
  paintSemanticLayout(container, moved, { ...options, ariaHidden: false });
  expect(container.children[1]).toBe(shell);
  expect(shell.style).toMatchObject({
    left: '2.5px',
    top: '750px',
    width: '500px',
    height: '735px',
  });
  expect(shell.hasAttribute('aria-hidden')).toBe(false);
  expect(shell.hasAttribute('role')).toBe(false);
  expect(shell.childElementCount).toBe(0);
  paintSemanticLayout(container, moved, options);
  expect(shell.getAttribute('aria-hidden')).toBe('true');
  expect(shell.getAttribute('role')).toBe('presentation');
});

test('discarding a page preserves the correct frames on both sides of the gap', () => {
  const container = document.createElement('div');
  const layout = pages();
  const options = { materialize: new Set([0, 1]), scale: 1 };
  paintSemanticLayout(container, layout, options);
  const before = [...container.children];
  expect(before.length).toBeGreaterThan(3);
  discardRetainedPaintOf(container, [before[1]!]);
  paintSemanticLayout(container, layout, options);
  expect(container.children[0]).toBe(before[0]!);
  expect(container.children[1]).not.toBe(before[1]!);
  expect(container.children[2]).toBe(before[2]!);
  expect(container.lastElementChild).toBe(before.at(-1)!);
  expect([...container.children].map((el) => el.getAttribute('data-page-index'))).toEqual(
    layout.pages.map((p) => String(p.index))
  );
});

test('only a few dense pages at normal size request separate paint layers', () => {
  const grid = '<w:gridCol w:w="480"/>'.repeat(16);
  const row = '<w:tr>' + '<w:tc><w:p/></w:tc>'.repeat(16) + '</w:tr>';
  const layout = pages(`<w:tbl><w:tblGrid>${grid}</w:tblGrid>${row.repeat(16)}</w:tbl>`);
  const container = document.createElement('div');
  const visible = new Set([0, 1]);
  const hinted = () => container.querySelectorAll('[data-docx-dense-table]');
  paintSemanticLayout(container, layout, { materialize: visible, scale: 1 });
  expect(hinted()).toHaveLength(1);
  const first = container.firstElementChild;
  expect(hinted()[0]).toBe(first);
  // A wider viewport can keep the exact page record and element.
  paintSemanticLayout(container, layout, { scale: 1 });
  expect(container.firstElementChild).toBe(first);
  expect(hinted()).toHaveLength(0);
  paintSemanticLayout(container, layout, { materialize: visible, scale: 1 });
  expect(hinted()[0]).toBe(first);
  paintSemanticLayout(container, layout, { materialize: visible, scale: 3 });
  expect(hinted()).toHaveLength(0);
  paintSemanticLayout(container, layout, { materialize: new Set([1]), scale: 1 });
  expect(hinted()).toHaveLength(0);
});
