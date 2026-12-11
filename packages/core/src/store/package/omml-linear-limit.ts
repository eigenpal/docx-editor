// Equation size limits: whether only the size limits of compact input stop an equation's
// compact linear form, and which limit written OMML passes.

import { renderReversibleLinearMath } from './linear-math-render.ts';
import type { EquationExpression } from './omml-equation-expression.ts';
import type { OoxmlNode } from './ooxml-tree.ts';
import {
  type ResolvedOmmlLimits,
  DEFAULT_OMML_LIMITS,
  equationExpressionToLinearMath,
  parseLinearMath,
} from './omml-equation.ts';

/**
 * The equation limit that alone stops `expression` from having a compact linear form, or
 * null. An equation that the projection draws can still spell more than 512 characters, such
 * as a 16 by 16 matrix; its form then fails only the limits of compact input. The check renders
 * with wider limits, which stay bounded because a drawn expression is bounded.
 *
 * @internal
 */
export function equationLinearMathLimit(
  expression: EquationExpression
): 'depth-limit' | 'node-limit' | 'text-limit' | null {
  if (equationExpressionToLinearMath(expression) !== '') return null;
  const wide = {
    maxDepth: DEFAULT_OMML_LIMITS.maxDepth * 4,
    maxNodes: DEFAULT_OMML_LIMITS.maxNodes * 16,
    maxTextLength: DEFAULT_OMML_LIMITS.maxTextLength * 16,
  };
  const rendered = renderReversibleLinearMath(expression, (input) => parseLinearMath(input, wide));
  if (rendered === '') return null;
  if (rendered.length > DEFAULT_OMML_LIMITS.maxTextLength) return 'text-limit';
  const parsed = parseLinearMath(rendered);
  return !parsed.ok && (parsed.reason === 'depth-limit' || parsed.reason === 'node-limit')
    ? parsed.reason
    : null;
}

/**
 * Which limit the written OMML passes when its projection stops: depth (from the `m:oMath`
 * at 1), element count, or else the text that the projection collects.
 */
export function writtenLimitReason(
  equation: OoxmlNode,
  limits: ResolvedOmmlLimits
): 'depth-limit' | 'node-limit' | 'text-limit' {
  let nodes = 0;
  let depthExceeded = false;
  const visit = (node: OoxmlNode, depth: number): void => {
    nodes += 1;
    if (depth > limits.maxDepth) depthExceeded = true;
    if (node.kind !== 'textValue') for (const child of node.children) visit(child, depth + 1);
  };
  visit(equation, 1);
  if (depthExceeded) return 'depth-limit';
  return nodes > limits.maxNodes ? 'node-limit' : 'text-limit';
}
