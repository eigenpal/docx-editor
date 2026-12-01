// Ruler lengths as display text: the tooltip while a handle is dragged, the slider value
// that a screen reader reads, and the title of a tab stop mark.
//
// The number takes the Root locale with Latin digits (`formatMeasurement`), and the unit
// symbol comes from the catalog (`units.inch`, `units.cm`), so a German ruler reads `1,27 cm`.

import { useCallback } from 'react';
import { formatMeasurement, MEASUREMENT_UNIT_LABELS } from '@docx-editor.dev/core/editor';
import type { MeasurementUnit } from '@docx-editor.dev/core/editor';
import { useTranslation } from '../../i18n';
import { useMeasurementUnit } from '../../editor/measurement-unit-context';

/** A twips length as `1.27 cm`, in `unit` and the number format of the enclosing Root. */
export function useRulerLengthText(unit: MeasurementUnit): (twips: number) => string {
  const { t } = useTranslation();
  const { locale } = useMeasurementUnit();
  return useCallback(
    (twips: number) =>
      `${formatMeasurement(twips, unit, locale)} ${t(MEASUREMENT_UNIT_LABELS[unit])}`,
    [t, unit, locale]
  );
}
