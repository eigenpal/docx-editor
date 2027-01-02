// Explicit, scalar-only evaluation of field instructions. ECMA-376 Part 1,
// §17.16.1 (=), §17.16.5.10 (COMPARE), §17.16.5.26 (IF). An operand value
// cannot introduce a quote, a comparison operator, a function, or a switch.
import { MAX_FIELD_INSTRUCTION_CHARS } from '../store/package/field-nodes.ts';
import { FIELD_OPERAND_SLOT, MAX_FIELD_OPERANDS } from '../store/store/tree-op-field-locate.ts';
import { MAX_FIELD_RESULT_TEXT_CHARS } from '../store/store/tree-op-field-results.ts';
import { calculateField } from '../store/store/field-arithmetic.ts';
import { valueFormat, formattedValue } from './field-value-format.ts';

export const EXPRESSION_INSTRUCTION = /^\s*(?:=|(?:IF|COMPARE)(?=\s|$))/i;

interface Input {
  readonly values: readonly (string | null)[];
  readonly bookmark: (name: string) => string | null;
  readonly cells?: (reference: string) => readonly string[] | null | undefined;
  readonly separator: string | null;
}
interface Argument {
  readonly text: string;
  readonly quoted: boolean;
  readonly literal: boolean;
}

const DECIMAL = /^[+-]?(?:\d{1,16}(?:\.\d{0,10})?|\.\d{1,10})$/;

// Compare Unicode characters. Cap retries for a long repeated suffix after '*'.
// Use no file-derived regular expression.
function wildcard(pattern: string, subject: string): boolean | null {
  const p = Array.from(pattern),
    s = Array.from(subject);
  let pi = 0,
    si = 0,
    star = -1,
    retry = 0,
    budget = 16384;
  while (si < s.length) {
    if (--budget <= 0) return null;
    if (p[pi] === '*') {
      star = pi++;
      retry = si;
    } else if (p[pi] === '?' || p[pi] === s[si]) {
      pi++;
      si++;
    } else if (star < 0) return false;
    else {
      pi = star + 1;
      si = ++retry;
    }
  }
  while (p[pi] === '*') pi++;
  return pi === p.length;
}

function compare(left: Argument, op: string, right: Argument): boolean | null {
  const a = left.text.toUpperCase(),
    b = right.text.toUpperCase();
  if (op === '=' || op === '<>') {
    const pattern =
      left.literal && left.quoted && /[?*]/.test(a)
        ? wildcard(a, b)
        : right.literal && right.quoted && /[?*]/.test(b)
          ? wildcard(b, a)
          : undefined;
    if (pattern !== undefined) return pattern === null ? null : pattern === (op === '=');
  }
  let order: number;
  if (!left.quoted && !right.quoted && DECIMAL.test(a.trim()) && DECIMAL.test(b.trim())) {
    if (Math.abs(Number(a)) > 1e15 || Math.abs(Number(b)) > 1e15) return null;
    order = Number(a) - Number(b);
  } else order = a < b ? -1 : a > b ? 1 : 0;
  switch (op) {
    case '=':
      return order === 0;
    case '<>':
      return order !== 0;
    case '<':
      return order < 0;
    case '<=':
      return order <= 0;
    case '>':
      return order > 0;
    case '>=':
      return order >= 0;
    default:
      return null;
  }
}

export function evaluateExpression(raw: string, input: Input): string | null {
  if (raw.length > MAX_FIELD_INSTRUCTION_CHARS || input.values.length > MAX_FIELD_OPERANDS)
    return null;
  const code = raw.trim();
  let slot = 0;
  const operand = () => input.values[slot++] ?? null;
  if (code.startsWith('=')) {
    const result = calculateField(code, {
      bookmark: input.bookmark,
      cells: input.cells,
      separator: input.separator,
      operand,
    });
    if (!result || slot !== input.values.length) return null;
    const format = valueFormat(result.switches);
    if (!format) return null;
    return formattedValue(format.picture || format.number ? result.value : result.display, format);
  }
  const keyword = /^(IF|COMPARE)\s+/i.exec(code);
  if (!keyword) return null;
  let index = keyword[0].length;
  function spaces() {
    while (index < code.length && /\s/.test(code[index]!)) index++;
  }
  function argument(branch = false): Argument | null {
    spaces();
    if (index >= code.length) return null;
    if (code[index] === '"') {
      index++;
      let text = '',
        literal = true;
      while (index < code.length) {
        const c = code[index++]!;
        if (c === '"') return { text, quoted: true, literal };
        if (c === FIELD_OPERAND_SLOT) {
          literal = false;
          const value = operand();
          if (value === null) return null;
          text += value;
        } else if (c === '\\') {
          const escaped = code[index++];
          if (escaped !== '"' && escaped !== '\\') return null;
          text += escaped;
        } else text += c;
        if (text.length > MAX_FIELD_RESULT_TEXT_CHARS) return null;
      }
      return null;
    }
    if (code[index] === FIELD_OPERAND_SLOT) {
      index++;
      const text = operand();
      return text === null ? null : { text, quoted: false, literal: false };
    }
    const start = index;
    while (index < code.length && !/[\s"\\=<>\u0000]/.test(code[index]!)) index++;
    const token = code.slice(start, index);
    if (!token) return null;
    if (DECIMAL.test(token) || branch) return { text: token, quoted: false, literal: true };
    if (!/^[\p{L}_][\p{L}\p{N}_]{0,63}$/u.test(token)) return null;
    const text = input.bookmark(token);
    return text === null ? null : { text, quoted: false, literal: false };
  }
  const left = argument();
  spaces();
  const op = /^(?:<>|<=|>=|[=<>])/.exec(code.slice(index));
  if (!left || !op) return null;
  index += op[0].length;
  const right = argument();
  if (!right) return null;
  const success = compare(left, op[0], right);
  if (success === null) return null;
  let result: string | number = Number(success);
  if (keyword[1]!.toUpperCase() === 'IF') {
    const yes = argument(true),
      no = argument(true);
    if (!yes || !no) return null;
    result = (success ? yes : no).text;
  }
  const format = valueFormat(code.slice(index));
  return format && slot === input.values.length ? formattedValue(result, format) : null;
}
