// A decimal dialog field for a plain number, such as spacing in points or a line
// spacing multiple. The empty-field rules of `MeasurementInput`, without a unit conversion.
//
// A controlled number input writes its value back after every change, so a field cleared to
// retype would snap back to the last number, and the old handlers wrote `0` for it. The field
// therefore keeps the typed text while it is edited and reports only text that is a number.
// Blur shows the stored number again, and so does a `value` that the typed text does not give
// (a clamp).

import {
  dialogDecimalText,
  stepDialogNumber,
  readDialogNumber,
} from '@docx-editor.dev/core/editor';
import { useMeasurementUnit } from './measurement-unit-context';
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
  /** Called when the user clears the field. */
  readonly onEmpty?: () => void;
}

/** Typed text, and the number that it gave the field. */
interface Draft {
  readonly text: string;
  readonly value: number | null;
}

/** A number field that keeps typed text and never reads an empty field as zero. */
export function DialogNumberInput({
  value,
  onValueChange,
  onEmpty,
  onBlur,
  onKeyDown,
  ...rest
}: DialogNumberInputProps): ReactElement {
  const { locale } = useMeasurementUnit();
  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => setDraft(null), [locale]);
  // A number that the typed text does not give replaces the text.
  const current = draft !== null && draft.value === value ? draft : null;
  useEffect(() => {
    if (draft !== null && current === null) setDraft(null);
  }, [draft, current]);
  const number = value;
  const edit = (text: string) => {
    const typed = readDialogNumber(text);
    setDraft({ text, value: typed ?? value });
    if (typed !== null) onValueChange(typed);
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
