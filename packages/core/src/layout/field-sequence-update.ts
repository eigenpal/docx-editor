// Explicit caption updates. SEQ (ECMA-376 Part 1, 17.16.5.56) and numeric
// formats (Part 1, 17.16.4.3.1 and 17.18.59, ST_NumberFormat). Read only the body story. A
// selection changes which results we write, never where counting starts.
import { MAX_FIELD_INSTRUCTION_CHARS } from '../store/package/field-nodes.ts';
import {
  formatReferenceNumber,
  generalFormatOf,
  type PageFieldNumberFormat,
} from './field-page-switches.ts';

interface Sequence {
  readonly restart?: number;
  readonly hidden: boolean;
  readonly name: string;
  readonly action: 'next' | 'repeat' | number;
  readonly format: PageFieldNumberFormat;
}

function sequenceName(token: string | undefined): string | null {
  return token && /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(token) ? token.toUpperCase() : null;
}

export function parseSequence(code: string): Sequence | null {
  if (code.length > MAX_FIELD_INSTRUCTION_CHARS) return null;
  const tokens = code.trim().split(/\s+/);
  const name = sequenceName(tokens[1]);
  if (tokens[0]?.toUpperCase() !== 'SEQ' || !name) return null;
  let hidden = false;
  let restart: number | undefined;
  let action: Sequence['action'] | undefined;
  let format: PageFieldNumberFormat | undefined;
  for (let i = 2; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.startsWith('\\*')) {
      const arg = token.length === 2 ? tokens[++i] : token.slice(2);
      if (!arg) return null;
      const parsed = generalFormatOf(arg);
      if (parsed === 'result') continue;
      if (!parsed || parsed === 'instruction' || format) return null;
      format = parsed;
      continue;
    }
    if (token.toLowerCase() === '\\h' && !hidden) {
      hidden = true;
      continue;
    }
    if (token.toLowerCase() === '\\s' && restart === undefined) {
      const level = tokens[++i];
      if (!level || !/^[1-9]$/.test(level)) return null;
      restart = Number(level) - 1;
      continue;
    }
    if (action !== undefined) return null;
    switch (token.toLowerCase()) {
      case '\\c':
        action = 'repeat';
        break;
      case '\\n':
        action = 'next';
        break;
      case '\\r': {
        const value = tokens[++i];
        if (!value || !/^(?:0|[1-9][0-9]{0,8})$/.test(value)) return null;
        action = Number(value);
        break;
      }
      default:
        return null;
    }
  }
  if (restart !== undefined && action !== undefined && action !== 'next') return null;
  return {
    name,
    action: action ?? 'next',
    format: format ?? 'decimal',
    hidden: hidden && !format,
    ...(restart !== undefined ? { restart } : {}),
  };
}

// A locked caption still occupies its position. An unknown switch can change
// the count, so that series stays unresolved until an explicit reset.
export function sequenceCounter() {
  const counts = new Map<string, number | null>();
  // A \s level is one-based. outlineLvl (CT_DecimalNumber, ECMA-376 Part 1,
  // 17.3.1.20) is zero-based. Each series sees a heading once, even if the
  // command selects just its second caption. Higher headings start a new chapter too.
  const headings = Array<number>(9).fill(0);
  const seen = new Map<string, number>();
  let order = 0;
  function heading(level: number) {
    order++;
    for (let i = 0; i < headings.length; i++) if (i >= level) headings[i] = order;
  }
  function next(code: string): string | null {
    const spec = parseSequence(code);
    if (!spec) {
      const name = sequenceName(
        code.slice(0, MAX_FIELD_INSTRUCTION_CHARS).trim().split(/\s+/, 2)[1]
      );
      if (name) counts.set(name, null);
      return null;
    }
    const start = spec.restart === undefined ? 0 : headings[spec.restart]!;
    const previous = start > (seen.get(spec.name) ?? 0) ? undefined : counts.get(spec.name);
    let value: number | null;
    if (typeof spec.action === 'number') value = spec.action;
    else if (spec.action === 'repeat') value = previous ?? null;
    else value = previous === null ? null : (previous ?? 0) + 1;
    // A repeat before the first caption consumes no number.
    if (spec.action !== 'repeat') {
      counts.set(spec.name, value);
      seen.set(spec.name, order);
    }
    if (spec.hidden && value !== null) return '';
    return value === null ? null : formatReferenceNumber(value, spec.format) || null;
  }
  return { heading, next };
}
