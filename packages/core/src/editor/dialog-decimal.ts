// The editor locale controls labels and fields. Keep all stored units unchanged:
// ECMA-376 Part 1 §17.3.1.33 w:spacing (CT_Spacing), §17.3.1.37 w:tab (CT_TabStop).
let last: { locale: string | undefined; decimal: string } | undefined;

/** Ungrouped text for editing. Preserve the precision of a line multiple. @internal */
export function dialogDecimalText(value: number | null, locale?: string): string {
  if (value === null) return '';
  const text = String(value);
  if (!text.includes('.')) return text;
  if (!last || last.locale !== locale) {
    const options = { numberingSystem: 'latn' };
    let formatter: Intl.NumberFormat;
    try {
      formatter = new Intl.NumberFormat(locale, options);
    } catch {
      formatter = new Intl.NumberFormat(undefined, options);
    }
    last = {
      locale,
      decimal: formatter.formatToParts(1.5).find((part) => part.type === 'decimal')?.value ?? '.',
    };
  }
  return text.replace('.', last.decimal);
}

/** Read a single decimal separator and optional exponent. @internal */
export function readDialogNumber(text: string): number | null {
  const raw = text.trim();
  if (raw.length > 32 || !/^[+-]?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:e[+-]?\d+)?$/i.test(raw))
    return null;
  const value = Number(raw.replace(',', '.'));
  return Number.isFinite(value) ? value : null;
}

/** Arrow keys step the displayed number within the input's limits. @internal */
export function stepDialogNumber(
  field: Pick<HTMLInputElement, 'value' | 'step' | 'min' | 'max' | 'readOnly'>,
  key: string
): number | null {
  if (field.readOnly || (key !== 'ArrowUp' && key !== 'ArrowDown') || field.step === 'any')
    return null;
  const step = readDialogNumber(field.step) ?? 1;
  if (step <= 0) return null;
  const value = readDialogNumber(field.value) ?? 0;
  const next = Number((value + (key === 'ArrowUp' ? step : -step)).toPrecision(14));
  const bounded = Math.max(
    readDialogNumber(field.min) ?? -Infinity,
    Math.min(readDialogNumber(field.max) ?? Infinity, next)
  );
  return Number.isFinite(bounded) ? bounded : null;
}
