import { COMPACT_MATRIX_FENCES, COMPACT_MATRIX_START } from './linear-math-parse.ts';
import type { EquationExpression, LinearMathParseResult } from './omml-equation.ts';

type Matrix = Extract<EquationExpression, { kind: 'matrix' }>;
type Delimiter = Extract<EquationExpression, { kind: 'delimiter' }>;

/**
 * A matrix (`m:m`, ECMA-376 Part 1, 22.1.2.60) whose `m:mPr` (22.1.2.68) compact syntax can
 * spell: every property at its default. Column groups (`m:mcs`, 22.1.2.67) may only center,
 * which is the default justification (`m:mcJc`, 22.1.2.65), so compact syntax writes none.
 */
function compactMatrix(value: Matrix): boolean {
  return (
    !value.controlProperties &&
    value.columns.every((group) => group.justification === 'center') &&
    value.baseJustification === 'center' &&
    !value.hidePlaceholders &&
    value.rowSpacing.rule === 0 &&
    value.rowSpacing.value === 0 &&
    value.columnGap.rule === 0 &&
    value.columnGap.value === 0 &&
    value.minColumnWidth === 0
  );
}

/** A delimiter (`m:d`) with a fence pair around exactly one compact matrix, and defaults. */
function compactFencedMatrix(value: Delimiter): boolean {
  const only = value.items.length === 1 ? value.items[0]! : null;
  return (
    only?.kind === 'matrix' &&
    compactMatrix(only) &&
    !value.controlProperties &&
    COMPACT_MATRIX_FENCES.get(value.opening) === value.closing &&
    value.separator === '|' &&
    value.grow &&
    value.shape === 'centered'
  );
}

/** The matrices and delimiters in order, with their cells: what a reparse must keep. */
function structureOf(value: EquationExpression, into: string[] = []): string[] {
  switch (value.kind) {
    case 'matrix':
      // The cell text too: `a)` in a cell would read back as `a`, with `)` after the matrix.
      into.push(`m${value.rows.map((cells) => cells.map(render).join('\u0000')).join('\u0001')}`);
      for (const cells of value.rows) for (const cell of cells) structureOf(cell, into);
      break;
    case 'delimiter':
      into.push(`d${value.opening}${value.closing}`);
      for (const item of value.items) structureOf(item, into);
      break;
    case 'row':
      for (const item of value.items) structureOf(item, into);
      break;
    case 'fraction':
      structureOf(value.numerator, into);
      structureOf(value.denominator, into);
      break;
    case 'radical':
      if (value.degree) structureOf(value.degree, into);
      structureOf(value.radicand, into);
      break;
    case 'script':
      structureOf(value.base, into);
      if (value.subscript) structureOf(value.subscript, into);
      if (value.superscript) structureOf(value.superscript, into);
      break;
    case 'nary':
      if (value.lowerLimit) structureOf(value.lowerLimit, into);
      if (value.upperLimit) structureOf(value.upperLimit, into);
      structureOf(value.body, into);
      break;
    default:
      break;
  }
  return into;
}

function reversible(value: EquationExpression): boolean {
  // Compact syntax has no spelling for `m:ctrlPr` operator formatting.
  if ('controlProperties' in value && value.controlProperties) return false;
  switch (value.kind) {
    case 'fallback':
    case 'bar':
    case 'borderBox':
    // Compact syntax has no spelling for these structures.
    case 'equationArray':
    case 'function':
    case 'limit':
    case 'accent':
    case 'groupCharacter':
    case 'phantom':
      return false;
    case 'matrix':
      return compactMatrix(value) && value.rows.every((cells) => cells.every(reversible));
    case 'delimiter':
      return compactFencedMatrix(value) && reversible(value.items[0]!);
    case 'text':
      return value.format === undefined && !/[{}[\]^_√∑]/u.test(value.value);
    case 'row':
      return value.items.every(reversible);
    case 'fraction':
      // Nor for a fraction type other than the stacked bar.
      return (
        value.type === undefined && reversible(value.numerator) && reversible(value.denominator)
      );
    case 'radical':
      return reversible(value.radicand) && (!value.degree || reversible(value.degree));
    case 'script':
      return (
        reversible(value.base) &&
        (!value.subscript || reversible(value.subscript)) &&
        (!value.superscript || reversible(value.superscript))
      );
    case 'nary':
      return (
        value.operator === '∑' &&
        // Compact syntax writes limits below and above, so it has no spelling for `subSup`.
        value.limitLocation !== 'subSup' &&
        // Nor for `m:grow`, `m:subHide`, or `m:supHide`.
        !value.grow &&
        !value.lowerLimitHidden &&
        !value.upperLimitHidden &&
        reversible(value.body) &&
        (!value.lowerLimit || reversible(value.lowerLimit)) &&
        (!value.upperLimit || reversible(value.upperLimit))
      );
  }
}

function render(value: EquationExpression): string {
  switch (value.kind) {
    case 'row':
      return value.items.map(render).join('');
    case 'text':
      return value.value;
    case 'fallback':
      return value.text;
    // `reversible` refuses these kinds, so `render` never reaches them.
    case 'bar':
    case 'borderBox':
    case 'equationArray':
    case 'function':
    case 'limit':
    case 'accent':
    case 'groupCharacter':
    case 'phantom':
      return '';
    case 'delimiter':
      return value.opening + value.items.map(render).join(value.separator) + value.closing;
    case 'matrix':
      return `${COMPACT_MATRIX_START}${value.rows.map((cells) => cells.map(render).join('&')).join('@')})`;
    case 'fraction':
      return `{${render(value.numerator)}}/{${render(value.denominator)}}`;
    case 'radical':
      return `√${value.degree ? `[${render(value.degree)}]` : ''}{${render(value.radicand)}}`;
    case 'script':
      return (
        render(value.base) +
        (value.subscript ? `_{${render(value.subscript)}}` : '') +
        (value.superscript ? `^{${render(value.superscript)}}` : '')
      );
    case 'nary':
      return (
        value.operator +
        (value.lowerLimit ? `[${render(value.lowerLimit)}]` : '') +
        (value.upperLimit ? `^[${render(value.upperLimit)}]` : '') +
        `{${render(value.body)}}`
      );
  }
}

/** Render only expressions that the compact parser can recover without loss. */
export function renderReversibleLinearMath(
  expression: EquationExpression,
  parse: (input: string) => LinearMathParseResult
): string {
  if (!reversible(expression)) return '';
  const rendered = render(expression);
  const parsed = parse(rendered);
  // Parsing can regroup adjacent text into one script base without moving its visible exponent.
  // It must keep every matrix and delimiter, with its shape: text such as `&` in a cell would
  // otherwise read back as another cell.
  return parsed.ok &&
    render(parsed.expression) === rendered &&
    structureOf(parsed.expression).join(' ') === structureOf(expression).join(' ')
    ? rendered
    : '';
}
