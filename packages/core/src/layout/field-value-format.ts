// Result formats for explicit updates. ECMA-376 Part 1, numeric pictures
// §17.16.4.2, general formats §§17.16.4.3.1–17.16.4.3.3, ST_NumberFormat §17.18.59.
// Only format the result. Never use a document value as a format instruction.
import { formatNumericPicture, MAX_NUMERIC_PICTURE_CHARS } from './field-numeric-picture.ts';
import {
  generalFormatOf,
  formatReferenceNumber,
  type PageFieldNumberFormat,
} from './field-page-switches.ts';
import { formatRefText } from './field-ref-format.ts';
import { tokenizeInstruction, type RefSpecModifiers } from './field-ref-parse.ts';

interface ValueFormat {
  textCase?: RefSpecModifiers['textCase'];
  number?: PageFieldNumberFormat;
  picture?: string;
}
export function valueFormat(raw: string): ValueFormat | null {
  const args = tokenizeInstruction(raw.trim().replace(/\s+/g, ' '));
  if (!args) return null;
  const format: ValueFormat = {};
  for (let i = 0; i < args.length; i++) {
    const token = args[i]!;
    if (!token.startsWith('\\*') && !token.startsWith('\\#')) return null;
    const value = token.length === 2 ? args[++i] : token.slice(2);
    if (!value) return null;
    if (token[1] === '#') {
      const picture = value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
      if (
        format.picture ||
        format.number ||
        picture.length > MAX_NUMERIC_PICTURE_CHARS ||
        !/^(?:#,##)?[#]*0+(?:\.0{1,10})?$/.test(picture)
      )
        return null;
      format.picture = picture;
      continue;
    }
    const name = value.toUpperCase();
    if (name === 'UPPER' || name === 'LOWER' || name === 'FIRSTCAP' || name === 'CAPS') {
      if (format.textCase) return null;
      format.textCase = name;
      continue;
    }
    const kind = generalFormatOf(value);
    if (kind === 'result') continue;
    if (kind === 'instruction') return null;
    if (!kind || format.number || format.picture) return null;
    format.number = kind;
  }
  return format;
}

// Round decimal digits without applying an unbounded document-supplied precision.
export function roundFieldNumber(value: number, digits: number): number {
  const scale = 10 ** digits;
  const scaled = Math.abs(value) * scale;
  if (scaled >= Number.MAX_SAFE_INTEGER) return value;
  return (Math.sign(value) * Math.round(scaled + Math.min(1e-8, Number.EPSILON * scaled))) / scale;
}

export function formattedValue(value: string | number, format: ValueFormat): string | null {
  let text = String(value);
  if (format.picture || format.number) {
    if (typeof value === 'string' && !/^[+-]?\d{1,16}(?:\.\d{1,10})?$/.test(value)) return null;
    const n = Number(value);
    if (!Number.isFinite(n) || Math.abs(n) > 1e15) return null;
    if (format.number) {
      if (!Number.isInteger(n) || n < 0) return null;
      text = formatReferenceNumber(n, format.number);
      if (!text) return null;
    } else if (format.picture) {
      const [whole, fraction = ''] = format.picture.split('.');
      const rounded = roundFieldNumber(n, fraction.length);
      const [integer, places] = Math.abs(rounded).toFixed(fraction.length).split('.');
      const head = formatNumericPicture(Number(integer), whole!);
      if (head === null) return null;
      text = (rounded < 0 ? '-' : '') + head + (places ? '.' + places : '');
    }
  }
  return formatRefText(text, format.textCase);
}
