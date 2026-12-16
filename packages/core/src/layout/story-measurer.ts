import type { TextMeasurer } from './text-measurer.ts';

// A retained w:hdr or w:ftr (CT_HdrFtr, ECMA-376 Part 1, §17.10.4, 17.10.3)
// can lay out a NUMPAGES field (§17.16.5.42) again long after its first pass.
// That projector outlives the shaper when a font installation keeps the pages.
interface StoryMeasurement {
  current: TextMeasurer;
}

const measurements = new WeakMap<TextMeasurer, StoryMeasurement>();

export function storyMeasurement(measurer: TextMeasurer): Readonly<StoryMeasurement> {
  let measurement = measurements.get(measurer);
  if (!measurement) measurements.set(measurer, (measurement = { current: measurer }));
  return measurement;
}

/**
 * Only for equivalent producers on one surface. Its face-usage wrappers are
 * private to that surface, even when two editors share one host measurer.
 * One slot spans successive replacements without retaining earlier shapers.
 */
export function replaceStoryMeasurer(previous: TextMeasurer, next: TextMeasurer): void {
  const measurement = measurements.get(previous);
  if (!measurement || previous === next) return;
  // A later producer can reinstall the old measurer. Its fresh stories
  // must not inherit this slot or follow the replacement after release.
  measurements.delete(previous);
  measurement.current = next;
  measurements.set(next, measurement);
}
