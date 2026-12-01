// The unit the chrome shows lengths in, provided by `DocxEditorRoot`.

import { computed, inject, ref, type ComputedRef, type InjectionKey, type Ref } from 'vue';
import type { MeasurementUnit } from '@docx-editor.dev/core/editor';

/** Provided by the Root owner. Absent outside a Root, where the chrome shows inches. */
export const MeasurementUnitContext: InjectionKey<Readonly<Ref<MeasurementUnit>>> =
  Symbol('docx.measurementUnit');

/**
 * What {@link useMeasurementUnit} returns.
 *
 * @public
 */
export interface UseMeasurementUnitReturn {
  /** `'inch'` or `'cm'`. Updates when `measurementUnit` or `locale` on the Root changes. */
  readonly unit: ComputedRef<MeasurementUnit>;
}

/**
 * The unit the enclosing `DocxEditorRoot` shows lengths in: its `measurementUnit`, else the
 * default for its `locale`. Outside a Root the answer is `'inch'`. Use it to show lengths in
 * your own dialog layouts the way the built-in fields do. Call it in `setup`.
 *
 * @example
 * ```ts
 * import { formatMeasurement } from '@docx-editor.dev/core/editor';
 *
 * const { unit } = useMeasurementUnit();
 * const text = computed(() => formatMeasurement(values.value.indentLeft, unit.value));
 * ```
 *
 * @public
 */
export function useMeasurementUnit(): UseMeasurementUnitReturn {
  const provided = inject(MeasurementUnitContext, ref<MeasurementUnit>('inch'));
  // Anything but `'cm'` reads as inches, so a stray value from plain JavaScript cannot blank a label.
  return { unit: computed(() => (provided.value === 'cm' ? 'cm' : 'inch')) };
}
