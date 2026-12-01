// Ruler lengths as display text: the tooltip while a handle is dragged, the slider value
// that a screen reader reads, and the title of a tab stop mark.
//
// The number takes the Root locale with Latin digits (`formatMeasurement`), and the unit
// symbol comes from the catalog (`units.inch`, `units.cm`), so a German ruler reads `1,27 cm`.

import { formatMeasurement, MEASUREMENT_UNIT_LABELS } from '@docx-editor.dev/core/editor';
import type { MeasurementUnit } from '@docx-editor.dev/core/editor';
import { useTranslation } from '../../i18n';
import { useMeasurementUnit } from '../../editor/measurement-unit-context';

/**
 * A twips length as `1.27 cm`, in `unit` and the number format of the enclosing Root. Call
 * it in `setup`; call the returned function during render, so that it reads the current
 * catalog and locale.
 */
export function useRulerLengthText(): (twips: number, unit: MeasurementUnit) => string {
  const translation = useTranslation();
  const { locale } = useMeasurementUnit();
  return (twips, unit) =>
    `${formatMeasurement(twips, unit, locale.value)} ${translation.t(MEASUREMENT_UNIT_LABELS[unit])}`;
}
