import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { expect, test } from 'bun:test';
import { applyTreeOp } from '../../store/store/tree-ops.ts';
import { mockReadyImageResource } from '../../store/__tests__/drawing-ready-fixture.ts';
import { createLayoutSession } from '../../layout/layout-session.ts';
import { createParagraphLayoutCache } from '../../layout/layout-cache.ts';
import { load, lay, row, table } from '../../layout/__tests__/table-row-keep-fixtures.ts';
import { paintSemanticLayout } from '../semantic-paint.ts';
import { drawingUrlRegistryFor, type PaintImageUrlPort } from '../semantic-paint-drawings.ts';
import { retainedPaints } from '../semantic-paint-retained.ts';

const paragraph = '<w:p><w:r><w:t>Start</w:t></w:r></w:p>';

// A local edit of w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) in a w:r (CT_R,
// §17.3.2.25) leaves the following w:p (CT_P, §17.3.1.22) and w:tbl
// (CT_Tbl, §17.4.37) on their original pages.
for (const withTable of [false, true]) {
  test('typing above unchanged pages leaves their painted blocks alone, table=' + withTable, () => {
    const body = paragraph.repeat(96);
    const part = load(body + (withTable ? table([row('A'), row('B')]) : ''));
    const session = createLayoutSession();
    const cache = createParagraphLayoutCache();
    const first = lay(part, 15, { session, cache });
    const target = first.pages[0]!.fragments[0]!;
    if (target.kind !== 'paragraph') throw Error('expected a paragraph');
    const edit = applyTreeOp(part, {
      op: 'insertText',
      paragraphId: target.paragraphId,
      offset: 1,
      text: 'X',
    });
    if (!edit.ok) throw Error(edit.reason);
    const next = lay(edit.part, 15, { session, cache });
    const container = document.createElement('div');
    paintSemanticLayout(container, first, { scale: 1 });
    const retained = retainedPaints.get(container)!.pages;
    const untouched = retained.filter(({ record }) => record === next.pages[record.index]);
    expect(untouched.length).toBeGreaterThan(5);
    expect(
      untouched.some(({ record }) => record.fragments.some((block) => block.kind === 'table'))
    ).toBe(withTable);

    let reads = 0;
    for (const page of untouched) {
      const blocks = page.blocks;
      Object.defineProperty(page, 'blocks', {
        configurable: true,
        get() {
          reads++;
          return blocks;
        },
      });
    }
    paintSemanticLayout(container, next, { scale: 1 });
    const cold = document.createElement('div');
    paintSemanticLayout(cold, next, { scale: 1 });
    expect(container.innerHTML).toBe(cold.innerHTML);
    expect(reads).toBe(0);
  });
}

// A registry can own a URL without an element, or keep the element of a
// w:drawing (CT_Drawing, ECMA-376 Part 1 §17.3.3.9) while its resource changes.
test('paint checks the image keys only while the registry has entries', () => {
  const host = document.createElement('div');
  const revoked: string[] = [];
  const port: PaintImageUrlPort = {
    create: () => 'blob:generated',
    revoke: (url) => revoked.push(url),
  };
  const registry = drawingUrlRegistryFor(host, port);
  const layout = lay(load(paragraph));
  const page = layout.pages[0]!;
  // A fresh page bypasses the key cache. A paint without a port gives the
  // reference count of fragment reads for the text and all other layers.
  function paint(imageUrlPort?: PaintImageUrlPort) {
    let reads = 0;
    const measured = {
      ...page,
      get fragments() {
        reads++;
        return page.fragments;
      },
    };
    paintSemanticLayout(
      host,
      { ...layout, pages: [measured] },
      { scale: 1, ...(imageUrlPort ? { imageUrlPort } : {}) }
    );
    return reads;
  }
  const without = paint();
  expect(without).toBeGreaterThan(0);
  expect(paint(port)).toBe(without);

  const image = mockReadyImageResource({
    bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pixelWidth: 1,
    pixelHeight: 1,
  });
  if (image.kind !== 'ready') throw Error('expected a ready picture');
  registry.urlForReady(image.validatedHandle, image.mime);
  paint(port);
  expect(revoked).toEqual(['blob:generated']);

  const element = registry.imageFor!('unused', image.resourceKey, document);
  element.setAttribute('src', 'blob:generated');
  paint(port);
  expect(element.hasAttribute('src')).toBe(false);
  expect(registry.imageForPending!('unused')).toBeNull();
});
