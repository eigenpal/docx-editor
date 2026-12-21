// Register cleanup for each range test, including failed comparisons.
import type { PaginatedSurfaceRuntimeOptions } from '../surface-runtime-options.ts';
import { mountPaginatedSurface, type PaginatedSurface } from '../paginated-surface.ts';
import { decodePort } from './drawing-image-paste-fixture.ts';

const mounted: { surface: PaginatedSurface; container: HTMLElement }[] = [];
export function closeOpeningRanges() {
  for (const { surface, container } of mounted.splice(0)) {
    surface.destroy();
    container.remove();
  }
}

export function mountOpeningRange(bytes: Uint8Array, suggest = false): PaginatedSurface {
  const container = document.createElement('div');
  document.body.append(container);
  const options: PaginatedSurfaceRuntimeOptions = {
    progressiveOpen: true,
    ...(suggest ? { editingMode: 'suggest', author: 'Reviewer' } : {}),
    imageDecodePort: decodePort,
  };
  const result = mountPaginatedSurface(container, bytes, options);
  if (!result.ok) {
    container.remove();
    throw new Error(result.reason);
  }
  mounted.push({ surface: result.surface, container });
  return result.surface;
}
