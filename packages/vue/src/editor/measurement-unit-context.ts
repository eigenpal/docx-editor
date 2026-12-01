// The unit and number format the chrome shows lengths in, provided by `DocxEditorRoot`.

import { computed, inject, type ComputedRef, type InjectionKey } from 'vue';
import type { MeasurementUnit } from '@docx-editor.dev/core/editor';

/** The resolved settings a Root provides. */
export interface MeasurementSettings {
  readonly unit: MeasurementUnit;
  readonly locale: string | undefined;
}

/** Provided by the Root owner. Absent outside a Root, where the chrome shows inches. */
export const MeasurementUnitContext: InjectionKey<ComputedRef<MeasurementSettings>> =
  Symbol('docx.measurementUnit');

const OUTSIDE_ROOT = computed<MeasurementSettings>(() => ({ unit: 'inch', locale: undefined }));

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
  readonly unit: ComputedRef<MeasurementUnit>;
  /**
   * The language tag that formats lengths in display text: the Root's `locale`, else the active
   * catalog's `_lang`. `undefined` outside a Root, where the browser's format applies. Pass it to
   * `formatMeasurement`. Never use it for the `value` of a `type="number"` input, which always
   * takes a dot.
   */
  readonly locale: ComputedRef<string | undefined>;
}

/**
 * The unit the enclosing `DocxEditorRoot` shows lengths in, and the language tag it formats
 * them with. Outside a Root the unit is `'inch'`. Use it to show lengths in your own dialog
 * layouts the way the built-in fields do. Both refs change when `measurementUnit`, `locale`,
 * or the catalog language changes. Call it in `setup`.
 *
 * @example
 * ```ts
 * import { formatMeasurement } from '@docx-editor.dev/core/editor';
 *
 * const { unit, locale } = useMeasurementUnit();
 * const text = computed(() =>
 *   formatMeasurement(values.value.indentLeft, unit.value, locale.value)
 * );
 * ```
 *
 * @public
 */
export function useMeasurementUnit(): UseMeasurementUnitReturn {
  const provided = inject(MeasurementUnitContext, OUTSIDE_ROOT);
  return {
    unit: computed(() => provided.value.unit),
    locale: computed(() => provided.value.locale),
  };
}
