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
 *   back the same after it is written (for example a run `format` that no run of the
 *   equation has, or a value outside its OMML simple type). The refusal `detail` is the
 *   `EquationExpressionRejection`; `EquationOps.can(id, 'replaceExpression', x)` returns it
 *   without a write. A `linear` that parses but writes more OMML than the limits allow names
 *   the limit (`node-limit`, `depth-limit`) in `detail`; `EquationOps.can(id, 'replace', text)`
 *   names every refusal of compact text without a write.
 *
 * Concurrent edits: each write keeps the identity of the content that it does not change, so
 * in collaboration edits of different cells merge, also against a row insert or delete. Some
 * concurrent edits are lost, for example inside a row that the other participant moves. The
 * equations guide lists every limit:
 * https://docx-editor.dev/docs/2.x/guides/equations#concurrent-equation-edits.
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
