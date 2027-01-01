import type { SemanticLayout } from '../layout/semantic-records.ts';
import type { PaginatedSurface } from './paginated-surface-contract.ts';

/** Internal readers on a mounted surface. Ordinary pages need neither conversion. */
export interface SurfacePageRead {
  /** Restore running stories without forcing a new layout, even on a published snapshot. */
  readonly fullPageLayout?: (shown: SemanticLayout) => SemanticLayout;
  /** Screen labels can move the text to a different page. */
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
