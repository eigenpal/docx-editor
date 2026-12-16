// The exclusion zones a body page inherits from outside the current pass: the previous pass's
// drawing zones for that page, plus the host sheet's zones on a continued section's first page,
// or else the zones of header and footer tables.

import type { ExclusionZone } from './drawing-exclusion.ts';
import type { BlockLayoutOptions } from './semantic-layout-options.ts';

const NO_ZONES: readonly ExclusionZone[] = Object.freeze([]);

/** A getter for page `index`'s zones that recomputes only when the page changes. */
export function createPreviousPassZones(
  options: Pick<
    BlockLayoutOptions,
    'drawingExclusionZonesByPage' | 'priorZoneReads' | 'yieldHiddenFurnitureZones'
  >,
  continued: readonly ExclusionZone[] | undefined,
  furnitureHoldsTables: boolean,
  furnitureZones: (index: number, omitHidden?: boolean) => readonly ExclusionZone[]
): (index: number) => readonly ExclusionZone[] {
  const { drawingExclusionZonesByPage, priorZoneReads: reads, yieldHiddenFurnitureZones } = options;
  let cachedIndex = -1;
  let cached = NO_ZONES;
  return (index) => {
    if (cachedIndex === index) return cached;
    if (reads) {
      reads.first = Math.min(index, reads.first);
      reads.last = Math.max(index, reads.last);
    }
    const bodyZones = drawingExclusionZonesByPage?.get(index) ?? NO_ZONES;
    cachedIndex = index;
    cached = bodyZones;
    const hostZones = index === 0 ? continued : undefined;
    if (hostZones) {
      if (hostZones.length) cached = Object.freeze([...bodyZones, ...hostZones]);
    } else if (furnitureHoldsTables) {
      const zones = furnitureZones(index, yieldHiddenFurnitureZones);
      if (zones.length) cached = Object.freeze([...bodyZones, ...zones]);
    }
    return cached;
  };
}
