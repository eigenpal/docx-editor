// Why compact linear text cannot spell an equation that holds a matrix or a delimiter.
//
// Compact text spells a matrix (`m:m`, ECMA-376 Part 1, 22.1.2.60) only with default
// properties (`m:mPr`, 22.1.2.68), and a delimiter (`m:d`, 22.1.2.24) only as one fence pair
// around such a matrix. Each refusal names the first construct, in document order, that stops
// the compact form, so the equation popover can say what to change.

import {
  equationExpressionToLinearMath,
  equationLinearMathLimit,
  type EquationExpression,
} from '@docx-editor.dev/core/store';

/** A matrix property (`m:mPr`) other than a default. */
export const MATRIX_PROPERTIES_REFUSAL =
  'compact linear text cannot spell the properties of this matrix';
/** A delimiter around one matrix that sets a separator, growth, or shape. */
export const MATRIX_DELIMITER_REFUSAL =
  'compact linear text spells a delimiter only as one fence pair around a matrix';
/** Delimiter characters (`m:begChr`, `m:endChr`) that are not a compact fence pair. */
export const MATRIX_FENCE_REFUSAL =
  'compact linear text spells only (), [], ||, and ‖‖ around a matrix';
/** Cell text that would read back as other cells, such as `&`, `@`, or an unbalanced `)`. */
export const MATRIX_CELL_REFUSAL = 'compact linear text cannot spell the text of a matrix cell';
/** Equation text that spells the matrix notation itself, such as `■(`. */
export const MATRIX_NOTATION_TEXT_REFUSAL =
  'compact linear text cannot spell text that starts a matrix';
/** Typed rows that hold different numbers of cells. */
export const MATRIX_RAGGED_REFUSAL = 'every row of a matrix needs the same number of cells';
/** Typed compact text that does not parse, such as `x^` or an unclosed `■(`. */
export const COMPACT_SYNTAX_REFUSAL = 'the linear text is not a valid equation';
/** Typed compact text past the depth or node limit of one equation. */
export const COMPACT_SIZE_REFUSAL = 'the linear text is too large for one equation';
/** Typed compact text longer than the 512 characters of one equation. */
export const COMPACT_TEXT_REFUSAL = 'the linear text is longer than 512 characters';
/** An equation whose compact linear form passes the limits of compact input. */
export const COMPACT_FORM_TOO_LARGE_REFUSAL =
  'this equation is too large to edit as compact linear text';
/** A typed matrix with more than 64 rows or 64 columns, which the projection cannot draw. */
export const MATRIX_SIZE_REFUSAL = 'a matrix can have at most 64 rows and 64 columns';

/** The fence pairs that compact text spells around a matrix (see `linear-math-parse.ts`). */
const FENCES: ReadonlyMap<string, string> = new Map([
  ['(', ')'],
  ['[', ']'],
  ['|', '|'],
  ['‖', '‖'],
]);

type Matrix = Extract<EquationExpression, { kind: 'matrix' }>;

function defaultMatrix(value: Matrix): boolean {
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

const NOTATION = /■\(|\\matrix\(/u;

/**
 * The refusal for the first matrix, delimiter, or notation text in `expression` that compact
 * text cannot spell. Null when none stops it; other constructs keep their own refusals.
 */
export function compactStructureRefusal(expression: EquationExpression): string | null {
  switch (expression.kind) {
    case 'text':
      return NOTATION.test(expression.value) ? MATRIX_NOTATION_TEXT_REFUSAL : null;
    case 'fallback':
      return null;
    case 'delimiter': {
      const only = expression.items.length === 1 ? expression.items[0]! : null;
      // An ordinary delimiter, such as `(x+y)`, keeps the source formatting reason.
      if (only?.kind !== 'matrix') {
        return expression.items.map(compactStructureRefusal).find(Boolean) ?? null;
      }
      // `m:ctrlPr` formatting, such as bold or color, keeps the source formatting reason.
      if (expression.controlProperties) return null;
      if (FENCES.get(expression.opening) !== expression.closing) return MATRIX_FENCE_REFUSAL;
      if (expression.separator !== '|' || !expression.grow || expression.shape !== 'centered') {
        return MATRIX_DELIMITER_REFUSAL;
      }
      return compactStructureRefusal(only);
    }
    case 'matrix': {
      if (expression.controlProperties) return null;
      if (!defaultMatrix(expression)) return MATRIX_PROPERTIES_REFUSAL;
      for (const cells of expression.rows) {
        for (const cell of cells) {
          const reason = compactStructureRefusal(cell);
          if (reason) return reason;
          // A cell without a compact form of its own, such as formatted text, keeps the
          // refusal of that construct.
          if (equationExpressionToLinearMath(cell) === '') return null;
        }
      }
      if (equationExpressionToLinearMath(expression) !== '') return null;
      // Every cell has a form, so the matrix fails either the size limits or its cell text.
      return equationLinearMathLimit(expression) !== null
        ? COMPACT_FORM_TOO_LARGE_REFUSAL
        : MATRIX_CELL_REFUSAL;
    }
    case 'row':
      return expression.items.map(compactStructureRefusal).find(Boolean) ?? null;
    case 'bar':
    case 'borderBox':
    case 'phantom':
      return compactStructureRefusal(expression.body);
    case 'equationArray':
      return expression.rows.map(compactStructureRefusal).find(Boolean) ?? null;
    case 'function':
      return (
        compactStructureRefusal(expression.name) ?? compactStructureRefusal(expression.argument)
      );
    case 'limit':
      return compactStructureRefusal(expression.base) ?? compactStructureRefusal(expression.limit);
    case 'accent':
    case 'groupCharacter':
      return compactStructureRefusal(expression.base);
    case 'fraction':
      return (
        compactStructureRefusal(expression.numerator) ??
        compactStructureRefusal(expression.denominator)
      );
    case 'radical':
      return (
        (expression.degree ? compactStructureRefusal(expression.degree) : null) ??
        compactStructureRefusal(expression.radicand)
      );
    case 'script':
      return (
        [expression.base, expression.subscript, expression.superscript]
          .map((part) => (part ? compactStructureRefusal(part) : null))
          .find(Boolean) ?? null
      );
    case 'nary':
      return (
        [expression.lowerLimit, expression.upperLimit, expression.body]
          .map((part) => (part ? compactStructureRefusal(part) : null))
          .find(Boolean) ?? null
      );
  }
}
