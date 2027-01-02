// Layout supplies page operands and applies the saved display switches.
// Form edits and explicit field updates use the same bounded arithmetic.
import {
  compileArithmetic,
  formatDefault,
  MAX_CONSTANT_DECIMALS,
  MAX_FORMULA_OPERANDS,
  roundDecimal,
  runProgram,
  type FormulaStep,
  type PageFormulaValues,
} from '../store/store/field-arithmetic.ts';
export {
  MAX_FORMULA_DEPTH,
  MAX_FORMULA_OPERANDS,
  MAX_FORMULA_TOKENS,
  type FormulaStep,
  type PageFormulaValues,
} from '../store/store/field-arithmetic.ts';
import type { AllowlistedPageField, AllowlistedPageFieldMatch } from './field-instruction.ts';
import { formatNumericPicture, MAX_NUMERIC_PICTURE_CHARS } from './field-numeric-picture.ts';
import {
  formatPageFieldNumber,
  parsePageFieldInstruction,
  type PageFieldSwitches,
} from './field-page-switches.ts';

/**
 * A compiled formula: its postfix program and the page fields it reads.
 *
 * Plain data, so a body page-field marker can carry it to document finalize.
 */
export interface PageFormula {
  readonly program: readonly FormulaStep[];
  readonly kinds: readonly AllowlistedPageField[];
}

/** One page-field operand of a formula, at its offset in the formula's own instruction text. */
export interface FormulaOperandSlot {
  readonly offset: number;
  readonly match: AllowlistedPageFieldMatch;
}

/** True when a `\#` picture is one {@link formatPageFormula} can render for any value. */
function formulaPictureSupported(picture: string): boolean {
  if (picture.length === 0 || picture.length > MAX_NUMERIC_PICTURE_CHARS) return false;
  return formatNumericPicture(0, picture) !== null;
}

/** A compiled `=` formula, or the single page field it reduces to (`= { PAGE }`). */
export type CompiledPageFormula =
  | { readonly single: AllowlistedPageFieldMatch; readonly switches: PageFieldSwitches }
  | { readonly formula: PageFormula; readonly switches: PageFieldSwitches };

/**
 * Compile an `=` formula instruction with its page-field operands, or null when any part falls
 * outside the subset this module evaluates.
 *
 * `instruction` is the formula's own instruction text without the nested operand fields, and
 * each slot's offset is where its operand field began in that text. The switches after the
 * expression go through the page-field switch grammar (`field-page-switches.ts`). Each operand
 * must render as a number: `\* Arabic` or no switch at all.
 */
export function compilePageFormula(
  instruction: string,
  slots: readonly FormulaOperandSlot[]
): CompiledPageFormula | null {
  if (slots.length === 0 || slots.length > MAX_FORMULA_OPERANDS) return null;
  for (const { match } of slots) {
    if (match.picture !== undefined || match.formula !== undefined) return null;
    if (match.numberFormat !== undefined && match.numberFormat !== 'decimal') return null;
  }
  const tokenized = compileArithmetic(instruction, slots);
  if (tokenized === null) return null;
  const collapsed = tokenized.switches.replace(/\s+/g, ' ').trim();
  const parsed = parsePageFieldInstruction(collapsed.length > 0 ? `= ${collapsed}` : '=');
  if (parsed === null || parsed.keyword !== '=') return null;
  const switches: PageFieldSwitches = {
    ...(parsed.picture !== undefined ? { picture: parsed.picture } : {}),
    ...(parsed.numberFormat !== undefined ? { numberFormat: parsed.numberFormat } : {}),
  };
  const { program } = tokenized;
  const first = program[0];
  if (program.length === 1 && first?.op === 'field') {
    return { single: slots[0]!.match, switches };
  }
  if (switches.picture !== undefined && !formulaPictureSupported(switches.picture)) return null;
  const kinds: AllowlistedPageField[] = [];
  for (const { match } of slots) if (!kinds.includes(match.kind)) kinds.push(match.kind);
  return { formula: { program, kinds }, switches };
}

/** True when every character of a picture is a `0` digit position. */
function onlyRequiredDigits(picture: string): boolean {
  for (const char of picture) if (char !== '0') return false;
  return true;
}

/**
 * The text a compiled formula shows for one page, or null when it has no value there: a
 * division by zero, a step past the magnitude cap, or a result its switches cannot render.
 * The caller then keeps the field's saved result.
 *
 * Without switches the value shows its decimal places, rounded half away from zero, with
 * trailing zeros removed. A `\#` picture rounds to a whole number first; a negative value
 * renders only through a picture of `0` positions, with a leading minus sign. A `\*` number
 * format renders only a whole, non-negative value.
 */
export function formatPageFormula(
  formula: PageFormula,
  values: PageFormulaValues,
  switches: PageFieldSwitches
): string | null {
  const result = runProgram(formula.program, values);
  if (result === null) return null;
  if (switches.numberFormat !== undefined) {
    const whole = roundDecimal(result.value, MAX_CONSTANT_DECIMALS);
    if (!Number.isInteger(whole) || whole < 0) return null;
    return formatPageFieldNumber(whole, switches.numberFormat);
  }
  if (switches.picture !== undefined) {
    const whole = roundDecimal(result.value, 0);
    if (whole >= 0) return formatNumericPicture(whole, switches.picture);
    if (!onlyRequiredDigits(switches.picture)) return null;
    const digits = formatNumericPicture(-whole, switches.picture);
    return digits === null ? null : `-${digits}`;
  }
  return formatDefault(result);
}
