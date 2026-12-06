// A face that the host page loads after the first layout.
//
// With no font file for a family, the browser measures and paints it. A host `@font-face` rule
// starts to load when the family is first used, so the first layout holds the widths of the
// fallback face, and paint moves to the real face when it arrives. The font face set reports
// the load (`loadingdone`). The surface then measures its faces again and lays out again when
// one of them changed, and only then.

import { GlobalRegistrator } from '@happy-dom/global-registrator';
if (!GlobalRegistrator.isRegistered) GlobalRegistrator.register();

import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { FontSource } from '../../contracts/editor.ts';
import { composeFontConfiguration } from '../../layout/font-composition.ts';
import {
  DEFAULT_RUN_STYLE,
  linesOf,
  resolveDefaultSurfaceMeasurer,
  sha256FontBytes,
  tryCreateCanvasMeasurer,
  type CanvasTextContext,
  type LayoutShapingOptions,
} from '../../layout/index.ts';
import { refreshMeasuredFaces } from '../../layout/measured-face-refresh-port.ts';
import { createLayoutShaping, disposeLayoutShaping } from '../font-configuration.ts';
import { createFontFaceUsage } from '../font-face-usage.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { resolvedFontMeasurement } from '../resolved-font-measurement.ts';
import { MEASUREMENT_SCALE } from '../surface-measurement.ts';
import { docx } from './paginated-surface-fixtures.ts';

/** The families the host page has a loaded face for. */
const loaded = new Set<string>();
let measurements = 0;

/** A 2d context: a family with a loaded face is wider than the fallback face. */
function hostContext(): CanvasTextContext {
  let font = '';
  return {
    get font() {
      return font;
    },
    set font(value: string) {
      font = value;
    },
    measureText(text: string) {
      measurements += 1;
      const sizePx = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 11);
      const wide = [...loaded].some((family) => font.includes(family));
      return {
        width: text.length * sizePx * (wide ? 0.7 : 0.5),
        fontBoundingBoxAscent: sizePx * (wide ? 1 : 0.9),
        fontBoundingBoxDescent: sizePx * 0.25,
      };
    },
  };
}

const originalGetContext = HTMLCanvasElement.prototype.getContext;
const fontSet = new EventTarget();
const originalFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
const surfaces: PaginatedSurface[] = [];
beforeEach(() => {
  loaded.clear();
  HTMLCanvasElement.prototype.getContext = (() =>
    hostContext()) as unknown as typeof originalGetContext;
  Object.defineProperty(document, 'fonts', { configurable: true, value: fontSet });
});
afterEach(() => {
  for (const surface of surfaces.splice(0)) surface.destroy();
  HTMLCanvasElement.prototype.getContext = originalGetContext;
  if (originalFonts) Object.defineProperty(document, 'fonts', originalFonts);
  else Reflect.deleteProperty(document, 'fonts');
});

const SENTENCE = 'The parties agree to the terms set out in this agreement and its schedules. ';
const body = Array.from(
  { length: 6 },
  () =>
    '<w:p><w:r><w:rPr><w:rFonts w:ascii="Hosted Sans" w:hAnsi="Hosted Sans"/></w:rPr>' +
    `<w:t xml:space="preserve">${SENTENCE.repeat(3)}</w:t></w:r></w:p>`
).join('');

function mount(options: Parameters<typeof mountPaginatedSurface>[2] = {}): PaginatedSurface {
  const container = document.createElement('div');
  const result = mountPaginatedSurface(container, docx(body), { scale: 1, ...options });
  if (!result.ok) throw new Error(result.reason);
  surfaces.push(result.surface);
  return result.surface;
}

const breaks = (surface: PaginatedSurface): string =>
  linesOf(surface.layout())
    .map((line) => `${line.spans[0]?.range.start}@${line.box.y.toFixed(3)}`)
    .join(' ');

test('a measured face that loads later lays the document out again', () => {
  const surface = mount();
  const before = breaks(surface);
  const beforeLayout = surface.layout();

  // A load of a face that layout does not use: no layout pass.
  loaded.add('Another Family');
  fontSet.dispatchEvent(new Event('loadingdone'));
  expect(surface.layout()).toBe(beforeLayout);

  loaded.add('Hosted Sans');
  fontSet.dispatchEvent(new Event('loadingdone'));
  const after = breaks(surface);
  expect(after).not.toBe(before);
  // The same lines as a surface that opens when the face is present.
  expect(after).toBe(breaks(mount()));
  // A zoom keeps that layout, and a second report of the same load changes nothing.
  const settled = surface.layout();
  expect(surface.setScale(1.5)).toBe(true);
  fontSet.dispatchEvent(new Event('loadingdone'));
  expect(surface.layout()).toBe(settled);
});

test('a destroyed surface ignores a later load', () => {
  const surface = mount();
  surface.destroy();
  surfaces.length = 0;
  loaded.add('Hosted Sans');
  measurements = 0;
  fontSet.dispatchEvent(new Event('loadingdone'));
  expect(measurements).toBe(0);
});

test('the canvas measurer finds a changed face and drops its cached values', () => {
  const measurer = tryCreateCanvasMeasurer({ context: hostContext() })!;
  const style = { ...DEFAULT_RUN_STYLE, fontFamily: 'Hosted Sans' };
  const width = measurer.measure('agreement', style);
  const box = measurer.lineMetrics(style);
  expect(refreshMeasuredFaces(measurer)).toBe(false);
  expect(measurer.measure('agreement', style)).toBe(width);

  loaded.add('Hosted Sans');
  // Until the check runs, the cached values stand.
  expect(measurer.measure('agreement', style)).toBe(width);
  expect(refreshMeasuredFaces(measurer)).toBe(true);
  expect(measurer.measure('agreement', style)).toBeGreaterThan(width);
  expect(measurer.lineMetrics(style).baseline).toBeGreaterThan(box.baseline);
  // The new values are the reference now.
  expect(refreshMeasuredFaces(measurer)).toBe(false);
  // A host measurer has no check.
  expect(refreshMeasuredFaces({ measure: () => 1, lineMetrics: () => box })).toBe(false);
});

const bytes = new Uint8Array(
  readFileSync(new URL('../../layout/__tests__/fixtures/fonts/DejaVuSans.ttf', import.meta.url))
);
const served: FontSource = {
  request: { family: 'Served Sans', weight: 400, style: 'normal' },
  id: 'served-sans-400',
  bytes,
  hash: sha256FontBytes(bytes),
  faceIndex: 0,
};
let shaping: LayoutShapingOptions;
const fonts = composeFontConfiguration({ sources: [served] });
beforeAll(async () => {
  shaping = await createLayoutShaping(fonts);
});
afterAll(() => disposeLayoutShaping(shaping));

test('a shaped measurer checks the faces that the browser measures for it', () => {
  // The editor shapes `Served Sans` from its bytes; the browser measures `Hosted Sans`.
  const fallback = resolveDefaultSurfaceMeasurer(MEASUREMENT_SCALE, { context: hostContext() });
  const { measurer, producer } = resolvedFontMeasurement(shaping, fonts, fallback, 1);
  const surface = mount({ measurer, producer });
  const before = breaks(surface);
  const shapedWidth = measurer.measure('agreement', {
    ...DEFAULT_RUN_STYLE,
    fontFamily: 'Served Sans',
  });

  loaded.add('Served Sans');
  fontSet.dispatchEvent(new Event('loadingdone'));
  expect(breaks(surface)).toBe(before);

  loaded.add('Hosted Sans');
  fontSet.dispatchEvent(new Event('loadingdone'));
  expect(breaks(surface)).not.toBe(before);
  expect(measurer.measure('agreement', { ...DEFAULT_RUN_STYLE, fontFamily: 'Served Sans' })).toBe(
    shapedWidth
  );
  // The record of used faces wraps the measurer and keeps the check.
  expect(refreshMeasuredFaces(createFontFaceUsage().wrap(measurer))).toBe(false);
});
