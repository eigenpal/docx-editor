// The unit and number format the chrome shows lengths in, published by `DocxEditor.Root`.

import { createContext, useContext } from 'react';
import type { MeasurementUnit } from '@docx-editor.dev/core/editor';

/**
 * What {@link useMeasurementUnit} returns.
 *
 * @public
 */
export interface UseMeasurementUnitReturn {
  /**
   * `'inch'` or `'cm'`: the Root's `measurementUnit`, else the default for its `locale`, else
   * the default for the active catalog's `_lang`.
   */
  readonly unit: MeasurementUnit;
  /**
   * The language tag that formats lengths in display text: the Root's `locale`, else the active
   * catalog's `_lang`. `undefined` outside a Root, where the browser's format applies. Pass it to
   * `formatMeasurement`. Never use it for the `value` of a `type="number"` input, which always
   * takes a dot.
   */
  readonly locale: string | undefined;
}

const OUTSIDE_ROOT: UseMeasurementUnitReturn = Object.freeze({ unit: 'inch', locale: undefined });

/** Inches and the browser's number format outside a `Root`, as the chrome showed before. */
export const MeasurementUnitContext = createContext<UseMeasurementUnitReturn>(OUTSIDE_ROOT);

/**
 * The unit the enclosing `DocxEditor.Root` shows lengths in, and the language tag it formats
 * them with. Outside a Root the unit is `'inch'`. Use it to show lengths in your own dialog
 * layouts the way the built-in fields do. Changes when `measurementUnit`, `locale`, or the
 * catalog language changes.
 *
 * @example
 * ```tsx
 * import { formatMeasurement } from '@docx-editor.dev/core/editor';
 *
 * const { unit, locale } = useMeasurementUnit();
 * const text = formatMeasurement(values.indentLeft, unit, locale); // twips to "1.27" or "1,27"
 * ```
 *
 * @public
 */
export function useMeasurementUnit(): UseMeasurementUnitReturn {
  return useContext(MeasurementUnitContext);
}
