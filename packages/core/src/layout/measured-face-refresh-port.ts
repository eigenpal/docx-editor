import type { TextMeasurer } from './text-measurer.ts';

// A measurer that asks the platform for advances (the browser canvas) caches what the faces
// measured at the time. A face that the host page loads later, for example through its own
// `@font-face` rule, changes those advances while no document content changes. This port lets
// the owner of a layout ask a measurer whether that happened. It is not part of the public
// measurer contract: a host measurer has no entry and answers "nothing moved".

type FaceRefresh = () => boolean;
const refreshes = new WeakMap<TextMeasurer, FaceRefresh>();

/** Give `measurer` the check that {@link refreshMeasuredFaces} runs. */
export function withMeasuredFaceRefresh<T extends TextMeasurer>(
  measurer: T,
  refresh: FaceRefresh
): T {
  refreshes.set(measurer, refresh);
  return measurer;
}

/** Give `to` the check of `from`, for a measurer that wraps another one and measures with it. */
export function forwardMeasuredFaceRefresh(from: TextMeasurer, to: TextMeasurer): void {
  const refresh = refreshes.get(from);
  if (refresh) refreshes.set(to, refresh);
}

/**
 * Measure again the faces that `measurer` used. True when one of them measures differently
 * now: the measurer then drops its cached widths and line boxes, and the layouts made from
 * them are stale.
 */
export function refreshMeasuredFaces(measurer: TextMeasurer | undefined): boolean {
  return (measurer && refreshes.get(measurer)?.()) ?? false;
}
