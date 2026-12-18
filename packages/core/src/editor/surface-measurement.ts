import type { PaginatedSurface, PaginatedSurfaceOptions } from './paginated-surface.ts';
import { resolveDefaultSurfaceMeasurer, type CanvasMeasurerOptions } from '../layout/index.ts';
import { tryCreateBrowserCanvasContext } from './browser-canvas-context.ts';
import { glyphFallbackStackOf } from '../layout/glyph-fallback-aliases.ts';
import { usedFontFacesOf } from './font-face-usage.ts';

/** The faces a surface's layout measures (`usedFontFacesOf`). */
export { createFontFaceUsage, registerUsedFontFaces, usedFontFacesOf } from './font-face-usage.ts';

type Measurement = Pick<
  PaginatedSurfaceOptions,
  'measurer' | 'producer' | 'fontAlias' | 'defaultFontFamily'
>;
const updates = new WeakMap<
  PaginatedSurface,
  (next: Measurement, restoreOnFailure: boolean) => void
>();

/** What a surface does around a measurement update that keeps its layout. */
export interface KeptLayoutHooks {
  /** Drop restorable opening work and finish any layout that cannot be interrupted. */
  settle(): void;
  /** Take the new measurer everywhere a layout to come reads one; `repaint` the pages too. */
  adopt(repaint: boolean): void;
}
const keptLayouts = new WeakMap<PaginatedSurface, KeptLayoutHooks>();

/**
 * Internal seam for an update that keeps the layout (see {@link registerSurfaceMeasurement}).
 * The layout stays, but the measurer before it does not: the editor releases its shaping, and a
 * released measurer answers with fallback widths. So everything that holds a measurer for a
 * layout to come takes the new one (`adopt`): the source of headers and footers does.
 *
 * The painted pages name the paint alias of each family (`fontAlias`). One alias names every
 * face of a family, so an answer that adds a face to a laid-out family renames its alias and
 * removes the old one from the font face set. The kept layout then paints again, or the pages
 * would draw a fallback face over the widths of the real one.
 */
export function registerKeptLayout(surface: PaginatedSurface, hooks: KeptLayoutHooks): void {
  keptLayouts.set(surface, hooks);
}

/**
 * The faces that the layout of `surface` measured, for the choice between a kept layout and a
 * new one (`laid-out-font-reuse.ts`). Drop a restorable opening pass and finish any other
 * paused pass. Resuming either with the old measurer would use released fonts for later pages.
 */
export function laidOutFontFacesOf(surface: PaginatedSurface) {
  keptLayouts.get(surface)?.settle();
  return usedFontFacesOf(surface);
}

/** Whether a family of the laid-out text, or the glyph fallback faces, paint under another alias. */
function paintsOtherFaces(surface: PaginatedSurface, previous: Measurement, next: Measurement) {
  if (previous.fontAlias === next.fontAlias) return false;
  if (glyphFallbackStackOf(previous.fontAlias) !== glyphFallbackStackOf(next.fontAlias))
    return true;
  const faces = usedFontFacesOf(surface);
  // Not known: paint again.
  if (!faces) return true;
  return faces.some((face) => {
    const family = face.family ?? next.defaultFontFamily;
    return !!family && previous.fontAlias?.(family) !== next.fontAlias?.(family);
  });
}

/**
 * Internal seam: refresh geometry without replacing the editing session or its history.
 *
 * A measurer with the same producer and default family as the one before measures the laid-out
 * text the same (`laid-out-font-reuse.ts`), so the layout stays: the measurer only lays out what
 * comes next, such as the rest of an opening.
 */
export function registerSurfaceMeasurement(
  surface: PaginatedSurface,
  read: () => Measurement,
  write: (next: Measurement) => void,
  refresh: () => void,
  // Flush text, whose caret geometry depends on the outgoing measurer.
  // A format in preparation holds no measurer or changed text offsets.
  flushText: () => void = () => surface.flushPendingInput()
): void {
  updates.set(surface, (next, restoreOnFailure) => {
    const previous = read();
    flushText();
    const keepsLayout =
      next.measurer !== undefined &&
      previous.measurer !== undefined &&
      next.producer !== undefined &&
      next.producer === previous.producer &&
      next.defaultFontFamily === previous.defaultFontFamily;
    try {
      write(next);
      if (!keepsLayout) refresh();
      else keptLayouts.get(surface)?.adopt(paintsOtherFaces(surface, previous, next));
    } catch (error) {
      if (restoreOnFailure) {
        write(previous);
        refresh();
      }
      throw error;
    }
  });
}

export function updateSurfaceMeasurement(
  surface: PaginatedSurface,
  next: Measurement,
  restoreOnFailure = true
): void {
  const update = updates.get(surface);
  if (!update) throw new Error('Surface does not support measurement updates');
  update(next, restoreOnFailure);
}

/**
 * CSS pixels per point at which the browser canvas measures text, at every zoom level.
 *
 * Layout is a function of the document and its fonts, never of the zoom: a measurer that
 * followed the zoom moved line and page breaks when the reader zoomed, and made every zoom
 * step a full layout pass. 96/72 is the painted size at 100%, so layout at 100% measures
 * exactly what paint draws. At other zoom levels paint draws the same text at another size
 * with unhinted advances, which scale with the size (see `canvas-measurer.ts`).
 */
export const MEASUREMENT_SCALE = 96 / 72;

/**
 * The measurer a surface uses when the host supplies none: the browser canvas of `container`'s
 * document, measuring with the faces that paint draws with (`fontAlias`). The editor creates the
 * canvas; layout only consumes the injected context.
 */
export function browserDefaultMeasurer(
  container: HTMLElement,
  fontAlias: PaginatedSurfaceOptions['fontAlias'],
  serifHangulFace: CanvasMeasurerOptions['serifHangulFace']
) {
  return resolveDefaultSurfaceMeasurer(MEASUREMENT_SCALE, {
    context: tryCreateBrowserCanvasContext(container.ownerDocument),
    ...(fontAlias ? { fontAlias } : {}),
    serifHangulFace,
  });
}
