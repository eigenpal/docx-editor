// The turn of a legacy VML shape (`rotation` in the `style` attribute of a shape element,
// ECMA-376 Part 4, 19.1.2.19).

import { turnGroupComponents } from './drawing-group-transform.ts';
import type { VectorShapeProjection } from './drawing-shape-projection.ts';

/** `shape` turned `degrees` clockwise about the centre of its extent. */
export function turnedLegacyShape(
  shape: VectorShapeProjection,
  degrees: number
): VectorShapeProjection {
  if (degrees === 0) return shape;
  const components = turnGroupComponents(shape.components, shape.extentEmu, {
    rotationDegrees: degrees,
    flipH: false,
    flipV: false,
  });
  return Object.freeze({
    ...shape,
    subpathsEmu: Object.freeze(components.flatMap((component) => [...component.subpathsEmu])),
    components: Object.freeze(components),
    overflowVisible: true as const,
    rotationDegrees: degrees,
  });
}
