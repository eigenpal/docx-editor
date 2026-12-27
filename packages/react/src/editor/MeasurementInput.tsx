// A decimal field for one length in the chrome's measurement unit.
//
// The length stays in twips; only the field converts. A controlled number input writes its
// value back after every change, so a field cleared to retype, or a partial number, would snap
// back to the last length. The field therefore keeps the typed text while it is edited, and
// reports a length only for text that parses. Blur shows the length again, and so does a
// `twips` value that the typed text does not give (a clamp, or a reset after Enter).

import { useEffect, useState } from 'react';
import type { InputHTMLAttributes, ReactElement } from 'react';
import {
  dialogDecimalText,
  stepDialogNumber,
  readDialogNumber,
  measurementToTwips,
  parseMeasurement,
  twipsToMeasurement,
} from '@docx-editor.dev/core/editor';
import type { MeasurementUnit } from '@docx-editor.dev/core/editor';
import { useMeasurementUnit } from './measurement-unit-context';

/**
 * Props of {@link MeasurementInput}. Other input attributes (`className`, `min`, `step`,
 * `aria-label`, …) go to the `<input>`.
 *
 * @public
 */
export interface MeasurementInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'onChange'
> {
  /** The length in twips, or `null` for an empty field (a mixed selection). */
  readonly twips: number | null;
  /** The unit of the field. Defaults to the unit of the enclosing Root (`useMeasurementUnit`). */
  readonly unit?: MeasurementUnit;
  /**
   * Each typed text that is a length, in twips. Partial text reports nothing.
   *
   * The field is controlled: set `twips` to the reported length in the same update. If
   * `twips` stays the same, the field shows that length again and the typed text is lost.
   */
  readonly onLengthChange: (twips: number) => void;
  /**
   * Called when the user clears the field. The field keeps its length unless you change
   * `twips`, for example to `null` to keep the field empty.
   */
  readonly onEmpty?: () => void;
}

/** Typed text, the length in twips that it gave the field, and the length before the edit. */
interface Draft {
  readonly text: string;
  readonly twips: number | null;
  readonly seed: number | null;
}

/**
 * A decimal field that shows a twips length in the measurement unit and reports typed lengths
 * in twips. Use it in custom dialog layouts. A field that is cleared, or holds partial text
 * such as `-`, keeps the typed text and reports no length, so the length stays. A field with
 * an empty value calls `onEmpty`. A value that the rounded display does not change (708 twips
 * shows 1.25 cm) reports the original twips. Update `twips` with each reported length, or
 * the field shows the old length again.
 *
 * @example
 * ```tsx
 * const { values, setValue } = usePageSetupDialog();
 * <MeasurementInput
 *   twips={values.marginTop}
 *   min={0}
 *   step={0.1}
 *   aria-label="Top margin"
 *   onLengthChange={(twips) => setValue('marginTop', Math.max(0, twips))}
 * />
 * ```
 *
 * @public
 */
export function MeasurementInput({
  twips,
  unit,
  onLengthChange,
  onEmpty,
  onBlur,
  onKeyDown,
  ...rest
}: MeasurementInputProps): ReactElement {
  const { unit: rootUnit, locale } = useMeasurementUnit();
  const fieldUnit = unit ?? rootUnit;
  const [draft, setDraft] = useState<Draft | null>(null);
  // Typed text is in the old unit, so a unit change shows the length again.
  useEffect(() => setDraft(null), [fieldUnit, locale]);
  // A length that the typed text does not give replaces the text.
  const current = draft !== null && draft.twips === twips ? draft : null;
  useEffect(() => {
    if (draft !== null && current === null) setDraft(null);
  }, [draft, current]);
  const number = twips === null ? null : twipsToMeasurement(twips, fieldUnit);
  const edit = (text: string) => {
    const numeric = readDialogNumber(text);
    const typed = numeric === null ? null : parseMeasurement(text.replace(',', '.'), fieldUnit);
    // The field shows a rounded length: 708 twips reads 1.25 cm, which is 709. Text that
    // reads as the length shown before the edit keeps its twips, so arrow-key steps up
    // and back down never move it.
    const seed = current === null ? twips : current.seed;
    const length =
      typed !== null &&
      seed !== null &&
      typed === measurementToTwips(twipsToMeasurement(seed, fieldUnit), fieldUnit)
        ? seed
        : typed;
    setDraft({ text, twips: length ?? twips, seed });
    if (length !== null) onLengthChange(length);
    else if (text.trim() === '') onEmpty?.();
  };
  return (
    <input
      {...rest}
      type="text"
      inputMode="decimal"
      role="spinbutton"
      aria-valuenow={number ?? undefined}
      aria-valuemin={rest.min === undefined ? undefined : Number(rest.min)}
      aria-valuemax={rest.max === undefined ? undefined : Number(rest.max)}
      value={current?.text ?? dialogDecimalText(number, locale)}
      onChange={(event) => edit(event.target.value)}
      onKeyDown={(event) => {
        onKeyDown?.(event);
        if (event.defaultPrevented || event.nativeEvent.isComposing) return;
        const next = stepDialogNumber(event.currentTarget, event.key);
        if (next === null) return;
        event.preventDefault();
        edit(dialogDecimalText(next, locale));
      }}
      onBlur={(event) => {
        setDraft(null);
        onBlur?.(event);
      }}
    />
  );
}
