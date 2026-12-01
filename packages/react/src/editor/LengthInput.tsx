// A `type="number"` field for one length in the chrome's measurement unit.
//
// The length stays in twips; only the field converts. A controlled number input writes its
// value back after every change, so a field cleared to retype, or a partial number, would snap
// back to the last length. The field therefore keeps the typed text while it is edited, and
// reports a length only for text that parses. Blur shows the length again.

import { useEffect, useState } from 'react';
import type { InputHTMLAttributes, ReactElement } from 'react';
import { parseMeasurement, twipsToMeasurement } from '@docx-editor.dev/core/editor';
import type { MeasurementUnit } from '@docx-editor.dev/core/editor';

export interface LengthInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  'type' | 'value' | 'onChange'
> {
  /** The length in twips, or `null` for an empty field (a mixed selection). */
  readonly twips: number | null;
  readonly unit: MeasurementUnit;
  /** Each typed text that is a length, in twips. Empty or partial text reports nothing. */
  readonly onLength: (twips: number) => void;
}

export function LengthInput({
  twips,
  unit,
  onLength,
  onBlur,
  ...rest
}: LengthInputProps): ReactElement {
  const [draft, setDraft] = useState<string | null>(null);
  // Typed text is in the old unit, so a unit change shows the length again.
  useEffect(() => setDraft(null), [unit]);
  return (
    <input
      {...rest}
      type="number"
      value={draft ?? (twips === null ? '' : twipsToMeasurement(twips, unit))}
      onChange={(event) => {
        const text = event.target.value;
        setDraft(text);
        const typed = parseMeasurement(text, unit);
        if (typed !== null) onLength(typed);
      }}
      onBlur={(event) => {
        setDraft(null);
        onBlur?.(event);
      }}
    />
  );
}
