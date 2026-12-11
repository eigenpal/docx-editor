// Sticky per-story field state, carried across layout passes. Split from `field-ref.ts`.

import type { OoxmlElement } from '../store/package/ooxml-tree.ts';

/**
 * Carry one story's map on the story's FIRST or LAST block object — the same anchor idiom the
 * list resolver's story memo uses — because a keystroke republishes the blocks array while
 * usually keeping both ends. Losing the map (both ends replaced in one commit) only
 * re-calibrates: a live field whose value has already diverged from its cache falls back to
 * that cache, which is the safe direction. Callers bound the map; entries past the cap
 * re-calibrate too.
 */
function carry<V>(
  byAnchorBlock: WeakMap<OoxmlElement, Map<string, V>>,
  blocks: readonly OoxmlElement[]
): Map<string, V> {
  const first = blocks[0];
  const last = blocks[blocks.length - 1];
  const carried =
    (first ? byAnchorBlock.get(first) : undefined) ??
    (last ? byAnchorBlock.get(last) : undefined) ??
    new Map<string, V>();
  if (first) byAnchorBlock.set(first, carried);
  if (last) byAnchorBlock.set(last, carried);
  return carried;
}

/** Sticky REF calibration verdicts for one story, keyed by field anchor id. */
const refVerdictsByAnchorBlock = new WeakMap<OoxmlElement, Map<string, boolean>>();

export function carriedVerdicts(blocks: readonly OoxmlElement[]): Map<string, boolean> {
  return carry(refVerdictsByAnchorBlock, blocks);
}

/**
 * PAGEREF calibration cells for one story, keyed by field anchor id. The cell must survive the
 * pass, not the verdict: finalize compares the computed page number against the cache the
 * first time it meets a cell, and keying that verdict on a per-pass object would re-calibrate
 * after every keystroke — flipping every live TOC number back to its stale cache.
 */
const pageRefCellsByAnchorBlock = new WeakMap<OoxmlElement, Map<string, object>>();

export function carriedPageRefCells<Cell extends object>(
  blocks: readonly OoxmlElement[]
): Map<string, Cell> {
  return carry(pageRefCellsByAnchorBlock, blocks) as Map<string, Cell>;
}
