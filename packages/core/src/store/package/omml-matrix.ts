// `m:m` (ECMA-376 Part 1, 22.1.2.60): read the properties of a supported matrix, and write them
// back for an emitted one.

import type {
  EquationExpression,
  EquationMatrixColumnGroup,
  EquationMatrixSpacing,
} from './omml-equation-expression.ts';
import {
  equationMathChild as namedChild,
  equationMathChildren as namedChildren,
} from './omml-run-format.ts';
import { mathOnOff, mathVal } from './omml-structure-support.ts';
import type { OoxmlGenericElementNode, OoxmlNode } from './ooxml-tree.ts';

type MatrixExpression = Extract<EquationExpression, { readonly kind: 'matrix' }>;
/** The properties of a matrix, without its cells and control source. */
type MatrixProperties = Omit<MatrixExpression, 'kind' | 'rows' | 'controlProperties'>;

const DEFAULT_SPACING: EquationMatrixSpacing = Object.freeze({ rule: 0, value: 0 });

/**
 * The `m:mPr` properties (`CT_MPr`, Part 1, 22.1.2.68) of a matrix that
 * `isSupportedExpressionNode` accepted. Each omitted property takes its default: `m:baseJc`
 * (Part 1, 22.1.2.9) is `center`, and `m:plcHide` (Part 1, 22.1.2.83) is off. The spacing
 * rules `m:rSpRule` (Part 1, 22.1.2.93) and `m:cGpRule` (Part 1, 22.1.2.19) are `0`, and so
 * are `m:rSp` (Part 1, 22.1.2.92), `m:cGp` (Part 1, 22.1.2.18), and `m:cSp` (Part 1,
 * 22.1.2.22). An `m:mc` without `m:count` covers one column (Part 1, 22.1.2.21), and one
 * without `m:mcJc` centers it (Part 1, 22.1.2.65).
 */
export function equationMatrixProperties(node: OoxmlGenericElementNode): MatrixProperties {
  const property = namedChild(node, 'mPr');
  const value = (name: string): string | undefined => {
    const child = property ? namedChild(property, name) : null;
    return child ? mathVal(child) : undefined;
  };
  const integer = (name: string): number => Number(value(name) ?? 0);
  const spacing = (rule: string, size: string): EquationMatrixSpacing => {
    const ruleValue = Number(value(rule) ?? 0) as EquationMatrixSpacing['rule'];
    const sizeValue = integer(size);
    return ruleValue === 0 && sizeValue === 0
      ? DEFAULT_SPACING
      : Object.freeze({ rule: ruleValue, value: sizeValue });
  };
  const columns = property ? namedChild(property, 'mcs') : null;
  const groups = (columns ? namedChildren(columns, 'mc') : []).map(
    (column): EquationMatrixColumnGroup => {
      const columnProperty = namedChild(column, 'mcPr');
      const count = columnProperty ? namedChild(columnProperty, 'count') : null;
      const justification = columnProperty ? namedChild(columnProperty, 'mcJc') : null;
      return Object.freeze({
        count: count ? Number(mathVal(count)) : 1,
        justification: ((justification && mathVal(justification)) ??
          'center') as EquationMatrixColumnGroup['justification'],
      });
    }
  );
  const hide = property ? namedChild(property, 'plcHide') : null;
  return {
    columns: Object.freeze(groups),
    baseJustification: (value('baseJc') ?? 'center') as MatrixProperties['baseJustification'],
    hidePlaceholders: mathOnOff(hide),
    rowSpacing: spacing('rSpRule', 'rSp'),
    columnGap: spacing('cGpRule', 'cGp'),
    minColumnWidth: integer('cSp'),
  };
}

/** The `m:mr` rows of a supported matrix, each with its `m:e` cells. */
export function equationMatrixRows(
  node: OoxmlGenericElementNode
): readonly (readonly OoxmlGenericElementNode[])[] {
  return namedChildren(node, 'mr').map((row) => namedChildren(row, 'e'));
}

/** Builds one emitted math element: a local name, its children, and an optional `m:val`. */
export type MathElementFactory = (
  localName: string,
  children?: readonly OoxmlNode[],
  value?: string
) => OoxmlGenericElementNode;

/**
 * The `m:mPr` children that write `expression` back, in `CT_MPr` schema order. Default
 * properties are not written.
 */
export function equationMatrixPropertyNodes(
  expression: MatrixExpression,
  element: MathElementFactory
): readonly OoxmlNode[] {
  const nodes: OoxmlNode[] = [];
  if (expression.baseJustification !== 'center')
    nodes.push(element('baseJc', [], expression.baseJustification));
  if (expression.hidePlaceholders) nodes.push(element('plcHide', [], '1'));
  const { rowSpacing, columnGap } = expression;
  if (rowSpacing.rule !== 0) nodes.push(element('rSpRule', [], `${rowSpacing.rule}`));
  if (columnGap.rule !== 0) nodes.push(element('cGpRule', [], `${columnGap.rule}`));
  if (rowSpacing.value !== 0) nodes.push(element('rSp', [], `${rowSpacing.value}`));
  if (expression.minColumnWidth !== 0)
    nodes.push(element('cSp', [], `${expression.minColumnWidth}`));
  if (columnGap.value !== 0) nodes.push(element('cGp', [], `${columnGap.value}`));
  if (expression.columns.length > 0) {
    const groups = expression.columns.map((group) =>
      element('mc', [
        element('mcPr', [
          element('count', [], `${group.count}`),
          element('mcJc', [], group.justification),
        ]),
      ])
    );
    nodes.push(element('mcs', groups));
  }
  return nodes;
}
