// The unit the chrome shows lengths in, published by `DocxEditor.Root`.

import { createContext, useContext } from 'react';
import type { MeasurementUnit } from '@docx-editor.dev/core/editor';

/** Inches outside a `Root`, as the chrome showed before the setting existed. */
export const MeasurementUnitContext = createContext<MeasurementUnit>('inch');

/**
 * What {@link useMeasurementUnit} returns.
 *
 * @public
 */
export interface UseMeasurementUnitReturn {
  /** `'inch'` or `'cm'`. Updates when `measurementUnit` or `locale` on the Root changes. */
  readonly unit: MeasurementUnit;
}

const INCH: UseMeasurementUnitReturn = Object.freeze({ unit: 'inch' });
const CM: UseMeasurementUnitReturn = Object.freeze({ unit: 'cm' });

/**
 * The unit the enclosing `DocxEditor.Root` shows lengths in: its `measurementUnit`, else the
 * default for its `locale`. Outside a Root the answer is `'inch'`. Use it to show lengths in
 * your own dialog layouts the way the built-in fields do.
 *
 * @example
 * ```tsx
 * import { formatMeasurement } from '@docx-editor.dev/core/editor';
 *
 * const { unit } = useMeasurementUnit();
 * const text = formatMeasurement(values.indentLeft, unit); // twips to "1.27"
 * ```
 *
 * @public
 */
export function useMeasurementUnit(): UseMeasurementUnitReturn {
  // Anything but `'cm'` reads as inches, so a stray value from plain JavaScript cannot blank a label.
  return useContext(MeasurementUnitContext) === 'cm' ? CM : INCH;
}
