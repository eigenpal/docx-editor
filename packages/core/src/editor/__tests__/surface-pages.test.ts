import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { describe, expect, test } from 'bun:test';
import { applyPageOffsets, surfaceExtent } from '../surface-pages.ts';
import { paintSemanticLayout } from '../../output/semantic-paint.ts';
import type { SemanticLayout } from '@docx-editor.dev/core/layout';

function syntheticLayout(
  pages: ReadonlyArray<{
    readonly index: number;
    readonly x?: number;
    readonly width: number;
    readonly y?: number;
    readonly height?: number;
  }>
): SemanticLayout {
  return {
    revision: 0,
    pages: pages.map((page) => ({
      index: page.index,
      box: {
        x: page.x ?? 0,
        y: page.y ?? page.index * 100,
        width: page.width,
        height: page.height ?? 100,
      },
      contentBox: { x: 0, y: 0, width: page.width, height: 100 },
      fragments: [],
    })),
  } as SemanticLayout;
}

describe('surfaceExtent width aggregation', () => {
  test('empty layout yields zero width and height', () => {
    const extent = surfaceExtent(syntheticLayout([]), undefined);
    expect(extent.width).toBe(0);
    expect(extent.height).toBe(0);
    expect(extent.pageOffsetX.size).toBe(0);
  });

  test('empty materialized set yields zero width', () => {
    const layout = syntheticLayout([{ index: 0, width: 612 }]);
    expect(surfaceExtent(layout, new Set()).width).toBe(0);
  });

  test('uses the right edge of the widest materialized page', () => {
    const layout = syntheticLayout([
      { index: 0, width: 612, x: 0 },
      { index: 1, width: 792, x: 12 },
      { index: 2, width: 500, x: 0 },
    ]);
    expect(surfaceExtent(layout, undefined).width).toBe(804);
    expect(surfaceExtent(layout, new Set([0, 2])).width).toBe(612);
    expect(surfaceExtent(layout, new Set([1])).width).toBe(804);
  });

  test('centres narrower pages when materialized widths differ', () => {
    const layout = syntheticLayout([
      { index: 0, width: 612 },
      { index: 1, width: 792 },
    ]);
    const extent = surfaceExtent(layout, new Set([0, 1]));
    expect(extent.width).toBe(792);
    expect(extent.pageOffsetX.get(0)).toBe(90);
    expect(extent.pageOffsetX.get(1)).toBe(0);
  });

  test('handles more pages than the spread argument limit without throwing', () => {
    // V8 caps call arguments around 65k; a hostile-but-valid document can exceed that.
    const pageCount = 70_000;
    const widestIndex = 42_000;
    const widestRight = 900;
    const layout = syntheticLayout(
      Array.from({ length: pageCount }, (_, index) => ({
        index,
        width: index === widestIndex ? widestRight : 612,
      }))
    );
    expect(() => surfaceExtent(layout, undefined)).not.toThrow();
    expect(surfaceExtent(layout, undefined).width).toBe(widestRight);
    expect(surfaceExtent(layout, new Set([widestIndex])).width).toBe(widestRight);
  });
});

test('changing visible page widths clears the previous centering on virtual pages', () => {
  const layer = document.createElement('div');
  const layout = syntheticLayout([
    { index: 0, width: 300, x: 2 },
    { index: 1, width: 400 },
  ]);
  const elements = layout.pages.map((page) => {
    const element = document.createElement('div');
    element.dataset.pageIndex = String(page.index);
    element.style.left = `${page.box.x}px`;
    layer.append(element);
    return element;
  });
  const positions = () => elements.map((element) => element.style.left);
  const uniform = surfaceExtent(layout, new Set([0]));
  const mixed = surfaceExtent(layout, new Set([0, 1]));
  applyPageOffsets(layer, layout, uniform, 1);
  expect(positions()).toEqual(['2px', '0px']);
  applyPageOffsets(layer, layout, mixed, 1.5);
  expect(positions()).toEqual(['75px', '0px']);
  applyPageOffsets(layer, layout, uniform, 1.5);
  expect(positions()).toEqual(['3px', '0px']);
});

test('centering follows retained pages across zoom, materialization and width changes', () => {
  const layer = document.createElement('div');
  const layout = syntheticLayout([
    { index: 0, width: 300, x: 2 },
    { index: 1, width: 400 },
  ]);
  function draw(scale: number, materialize: Set<number>) {
    paintSemanticLayout(layer, layout, { scale, materialize });
    applyPageOffsets(layer, layout, surfaceExtent(layout, materialize), scale);
    return (layer.children[0] as HTMLElement).style.left;
  }
  const mixed = new Set([0, 1]);
  expect(draw(1, mixed)).toBe('50px');
  expect(draw(1, mixed)).toBe('50px');
  expect(draw(1.5, mixed)).toBe('75px');
  expect(draw(1.5, new Set([0]))).toBe('3px');
  expect(draw(1.5, mixed)).toBe('75px');
  expect(draw(1.5, new Set([1]))).toBe('3px');
  expect(draw(1.5, mixed)).toBe('75px');
});
