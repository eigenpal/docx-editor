// Read the saved view once per mount. The authoring and export paths keep the document's
// original section and font measurements.
import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';
import type { OoxmlElement } from '@docx-editor.dev/core/store';
import {
  settingsAttributeValue as attr,
  settingsChildNamed as child,
  settingsOnOff,
} from '../store/package/settings-onoff.ts';
import type { StyleCascadeTable } from '../layout/style-cascade.ts';
import { createScreenMarkup } from '../layout/screen-markup.ts';
import { createCompactPages } from '../layout/compact-pages.ts';
import { ZOOM_MAX, ZOOM_MIN } from './zoom-fit.ts';

/** Internal readers on a mounted surface. Ordinary pages need neither conversion. */
export interface SurfacePageRead {
  /** Restore running stories without forcing a new layout, even on a published snapshot. */
  readonly fullPageLayout?: (shown: SemanticLayout) => SemanticLayout;
  /** Virtual pages and XML labels can move text away from its printed page. */
  readonly printedPages?: () => SemanticLayout;
}

export function fullLayoutOf(
  surface: PaginatedSurface & SurfacePageRead,
  layout = surface.layout()
): SemanticLayout {
  return surface.fullPageLayout?.(layout) ?? layout;
}

export function printedLayoutOf(surface: PaginatedSurface & SurfacePageRead): SemanticLayout {
  return surface.printedPages?.() ?? fullLayoutOf(surface);
}

function off(value: string | undefined): boolean {
  return value === '0' || value === 'off' || value === 'false';
}

// w:readModeInkLockDown (CT_ReadingModeInkLockDown, ECMA-376 Part 1 §17.15.1.66).
// w:actualPg is ST_OnOff (§22.9.2.7). Only an explicit false enables virtual pages.
function virtualPage(lock: OoxmlElement | null) {
  if (!lock || !off(attr(lock, 'actualPg'))) return undefined;
  // w:w and w:h are ST_PixelsMeasure (§17.18.67), at 96 pixels per inch.
  // Limit each edge to the same 44 inches as the section size reader.
  const edge = (name: string) => {
    const raw = attr(lock, name);
    if (!raw || !/^\d{1,8}$/.test(raw)) return 0;
    const px = Number(raw);
    return px <= 44 * 96 ? (px * 72) / 96 : 0;
  };
  const width = edge('w');
  const height = edge('h');
  // w:fontSz (ST_DecimalNumberOrPercent, §17.18.11) also occurs as an integer.
  const raw = attr(lock, 'fontSz');
  if (!width || !height || !raw || !/^\d{1,6}(?:(?:\.\d{1,8})?%)?$/.test(raw)) return undefined;
  const scale = Number(raw.replace(/%$/, '')) / 100;
  if (!(scale >= ZOOM_MIN && scale <= ZOOM_MAX)) return undefined;
  return { width, height, scale };
}

export function createSurfacePageView(
  settings: OoxmlElement | null | undefined,
  styles: () => StyleCascadeTable | undefined
) {
  const virtual = virtualPage(settings ? child(settings, 'readModeInkLockDown') : null);
  const review = settings && child(settings, 'revisionView');
  // w:view (CT_View, §17.15.1.92). The editor opens in print layout (ST_View, §17.18.102)
  // unless the document specifies another view. A virtual page takes precedence over both.
  const view = settings && child(settings, 'view');
  const compact =
    !virtual &&
    settings &&
    (!view || attr(view, 'val') === 'print') &&
    settingsOnOff(settings, 'doNotDisplayPageBoundaries');
  let prior: StyleCascadeTable | undefined;
  let reading: StyleCascadeTable | undefined;
  function readingStyles() {
    const source = styles();
    if (!virtual || !source) return source;
    if (source !== prior) {
      prior = source;
      reading = {
        ...source,
        readingPage: virtual,
        cacheToken:
          source.cacheToken + '|read:' + [virtual.width, virtual.height, virtual.scale].join(','),
        themeFonts: { ...source.themeFonts, readingScale: virtual.scale },
      };
    }
    return reading;
  }
  const markup = createScreenMarkup(settings, virtual ? readingStyles : styles);
  return {
    pages: compact ? createCompactPages() : undefined,
    styleCascade: markup.styles,
    proofing: markup.visibility,
    get needsPrintLayout() {
      return !!virtual || markup.xml;
    },
    virtual: !!virtual,
    textScale: virtual?.scale ?? 1,
    // w:revisionView (CT_TrackChangesView, §17.15.1.69). Each omitted ST_OnOff
    // (§22.9.2.7) defaults to visible. The markup area is independent of the edits.
    hideContentChanges: !!review && off(attr(review, 'insDel')),
    hideFormattingChanges: !!review && off(attr(review, 'formatting')),
  };
}
