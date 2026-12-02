// The input of `setMathEquation`: compact linear text, or a typed expression.

import type { EquationExpression } from '../package/omml-equation-expression.ts';

/**
 * Replace one preserved `m:oMath` atom (ECMA-376 Part 1, 22.1.2.77) as one unit.
 *
 * Internal OMML text never enters the paragraph offset space, so callers cannot leave a
 * partially edited math tree. Exactly one of `linear` and `expression` is set; an operation
 * with both or neither is refused with `invalid-property-value`.
 *
 * - `linear` is bounded compact linear math. It spells a matrix with default properties as
 *   `■(a&b@c&d)`, alone or in one fence pair such as `(■(…))`.
 * - `expression` is a typed expression, such as one read from the equation and changed. It
 *   writes every structure that the expression model has, a matrix (`m:m`, 22.1.2.60) among
 *   them. The operation is refused with `invalid-property-value` when the expression fails a
 *   bound (`DEFAULT_OMML_LIMITS`), holds a string that XML text cannot carry, or does not read
 *   back the same after it is written (for example run `format`, ragged matrix rows, or a
 *   value outside its OMML simple type). The refusal `detail` is the
 *   `EquationExpressionRejection`; `equationExpressionReplacementOmml` returns it without a
 *   write.
 *
 * Concurrent edits: each write keeps the identity of the content that it does not change, so
 * in collaboration these merge: edits of different cells, also against a row insert, a row
 * delete, a row move, or a write that changes several neighbor rows. The limits:
 * - Two replacements of the same cell keep both new values in that cell.
 * - When both participants change the structure at the same place, both changes stay.
 * - A row that one participant moves loses a concurrent edit inside it.
 * - A write that moves rows and also changes them, or that changes every cell of a row,
 *   loses a concurrent edit inside those rows.
 * - A write carries no move information, so a concurrent edit can follow the place of its
 *   cell instead of its content: in a matrix with one column, in rows that hold an identical
 *   cell at the same index, and in columns that a write moves and changes.
 * - A write that puts the matrix inside another structure loses a concurrent cell edit.
 * - A column insert against a concurrent row insert leaves ragged rows (text fallback).
 * - With identical rows or cells, a delete can remove a different one of them.
 *
 * See https://docx-editor.dev/docs/2.x/guides/equations#concurrent-equation-edits.
 */
export type SetMathEquationOp =
  | {
      readonly op: 'setMathEquation';
      readonly equationId: string;
      readonly linear: string;
      readonly expression?: never;
    }
  | {
      readonly op: 'setMathEquation';
      readonly equationId: string;
      readonly expression: EquationExpression;
      readonly linear?: never;
    };
