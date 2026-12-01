// A `type="number"` dialog field for a plain number, such as spacing in points or a line
// spacing multiple. The empty-field rules of `MeasurementInput`, without a unit conversion.
//
// A controlled number input writes its value back after every change, so a field cleared to
// retype would snap back to the last number, and the old handlers wrote `0` for it. The field
// therefore keeps the typed text while it is edited and reports only text that is a number.
// Blur shows the stored number again, and so does a `value` that the typed text does not give
// (a clamp).

import { useEffect, useState } from 'react';
import type { InputHTMLAttributes, ReactElement } from 'react';

/** Props of {@link DialogNumberInput}. Other input attributes go to the `<input>`. */
export interface DialogNumberInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'onChange'
> {
  /** The stored number, or `null` for an empty field (a mixed selection). */
  readonly value: number | null;
  /** Each typed text that is a number. Empty and partial text report nothing. */
  readonly onValueChange: (value: number) => void;
  /** The field value is empty: a cleared field, or partial text such as `-`. */
  readonly onEmpty?: () => void;
}

/** Typed text, and the number that it gave the field. */
interface Draft {
  readonly text: string;
  readonly value: number | null;
}

/** The number in a `type="number"` value, or `null` for an empty or unusable value. */
export function readDialogNumber(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

/** A number field that keeps typed text and never reads an empty field as zero. */
export function DialogNumberInput({
  value,
  onValueChange,
  onEmpty,
  onBlur,
  ...rest
}: DialogNumberInputProps): ReactElement {
  const [draft, setDraft] = useState<Draft | null>(null);
  // A number that the typed text does not give replaces the text.
  const current = draft !== null && draft.value === value ? draft : null;
  useEffect(() => {
    if (draft !== null && current === null) setDraft(null);
  }, [draft, current]);
  return (
    <input
      {...rest}
      type="number"
      value={current?.text ?? (value === null ? '' : value)}
      onChange={(event) => {
        const text = event.target.value;
        const typed = readDialogNumber(text);
        setDraft({ text, value: typed ?? value });
        if (typed !== null) onValueChange(typed);
        else if (text.trim() === '') onEmpty?.();
      }}
      onBlur={(event) => {
        setDraft(null);
        onBlur?.(event);
      }}
    />
  );
}
