// Projection and emission of the OMML structures that hold a base and named arguments:
// equation arrays, function apply, lower and upper limits, accents, group characters, and
// phantoms (ECMA-376 Part 1, 22.1.2). `omml-structure-support.ts` decides which source
// these read; anything else keeps the text fallback.

import type { EquationControlSource, EquationExpression } from './omml-equation-expression.ts';
import {
  equationMathChild as namedChild,
  equationMathChildren as namedChildren,
} from './omml-run-format.ts';
import {
  DEFAULT_ACCENT_CHARACTER,
  DEFAULT_GROUP_CHARACTER,
  mathOnOff,
  mathTopBot,
  mathVal,
} from './omml-structure-support.ts';
import type { OoxmlGenericElementNode, OoxmlNode } from './ooxml-tree.ts';

/** What the projection of one structure needs from the equation walk. */
export interface StructureProjection {
  /** The projected content of one argument container, such as `m:e`. */
  readonly container: (node: OoxmlGenericElementNode) => EquationExpression;
  /** The control marks of the structure's property element. */
  readonly control: (node: OoxmlGenericElementNode, propertyName: string) => EquationControlSource;
}

/** The `m:val` of one property of the structure's property element, when present. */
function property(
  node: OoxmlGenericElementNode,
  propertyName: string,
  name: string
): OoxmlGenericElementNode | null {
  const properties = namedChild(node, propertyName);
  return properties ? namedChild(properties, name) : null;
}

type BaseJustification = 'top' | 'center' | 'bottom';

/**
 * Project an `m:eqArr`, `m:func`, `m:limLow`, `m:limUpp`, `m:acc`, `m:groupChr`, or `m:phant`
 * that the allowlist accepted. Null for any other element.
 */
export function projectArgumentStructure(
  node: OoxmlGenericElementNode,
  walk: StructureProjection
): EquationExpression | null {
  const first = (name: string) => walk.container(namedChildren(node, name)[0]!);
  switch (node.localName) {
    case 'eqArr': {
      // `m:baseJc` (22.1.2.9) of `m:eqArrPr` (22.1.2.35); the default is `center`.
      const base = property(node, 'eqArrPr', 'baseJc');
      return Object.freeze({
        kind: 'equationArray',
        rows: Object.freeze(namedChildren(node, 'e').map((row) => walk.container(row))),
        baseJustification: ((base && mathVal(base)) ?? 'center') as BaseJustification,
        ...walk.control(node, 'eqArrPr'),
      });
    }
    case 'func':
      return Object.freeze({
        kind: 'function',
        name: first('fName'),
        argument: first('e'),
        ...walk.control(node, 'funcPr'),
      });
    case 'limLow':
    case 'limUpp':
      return Object.freeze({
        kind: 'limit',
        position: node.localName === 'limLow' ? 'lower' : 'upper',
        base: first('e'),
        limit: first('lim'),
        ...walk.control(node, `${node.localName}Pr`),
      });
    case 'acc': {
      const character = property(node, 'accPr', 'chr');
      return Object.freeze({
        kind: 'accent',
        character: (character && mathVal(character)) ?? DEFAULT_ACCENT_CHARACTER,
        base: first('e'),
        ...walk.control(node, 'accPr'),
      });
    }
    case 'groupChr': {
      const character = property(node, 'groupChrPr', 'chr');
      // `m:pos` (22.1.2.84) defaults to `bot`; an absent `m:vertJc` (22.1.2.119) means `top`.
      const position = mathTopBot(property(node, 'groupChrPr', 'pos')) ?? 'bot';
      const justification = mathTopBot(property(node, 'groupChrPr', 'vertJc')) ?? 'top';
      return Object.freeze({
        kind: 'groupCharacter',
        character: (character && mathVal(character)) ?? DEFAULT_GROUP_CHARACTER,
        position: position === 'top' ? 'top' : 'bottom',
        verticalJustification: justification === 'top' ? 'top' : 'bottom',
        base: first('e'),
        ...walk.control(node, 'groupChrPr'),
      });
    }
    case 'phant': {
      const flag = (name: string) => mathOnOff(property(node, 'phantPr', name));
      const show = property(node, 'phantPr', 'show');
      return Object.freeze({
        kind: 'phantom',
        body: first('e'),
        // `m:show` (22.1.2.96) is on when absent.
        show: show === null || mathOnOff(show),
        zeroWidth: flag('zeroWid'),
        zeroAscent: flag('zeroAsc'),
        zeroDescent: flag('zeroDesc'),
        transparent: flag('transp'),
        ...walk.control(node, 'phantPr'),
      });
    }
    default:
      return null;
  }
}

/** What the emission of one structure needs from the equation writer. */
export interface StructureEmission {
  /** A fresh math element with an optional `m:val`. */
  readonly element: (localName: string, val?: string) => OoxmlGenericElementNode;
  /** A fresh argument container that holds the nodes of `value`. */
  readonly container: (localName: string, value: EquationExpression | undefined) => OoxmlNode;
  /** A fresh structure with its property element (plus `m:ctrlPr`) and its arguments. */
  readonly structure: (
    localName: string,
    propertyName: string,
    properties: readonly OoxmlNode[],
    children: readonly OoxmlNode[]
  ) => OoxmlGenericElementNode;
}

type ArgumentStructure = Extract<
  EquationExpression,
  {
    readonly kind: 'equationArray' | 'function' | 'limit' | 'accent' | 'groupCharacter' | 'phantom';
  }
>;

/**
 * Write one argument structure as fresh OMML. Each property is written only when it differs
 * from its default, so the written OMML reads back as the same expression.
 */
export function emitArgumentStructure(
  expression: ArgumentStructure,
  emit: StructureEmission
): OoxmlGenericElementNode {
  switch (expression.kind) {
    case 'equationArray':
      return emit.structure(
        'eqArr',
        'eqArrPr',
        expression.baseJustification === 'center'
          ? []
          : [emit.element('baseJc', expression.baseJustification)],
        expression.rows.map((row) => emit.container('e', row))
      );
    case 'function':
      return emit.structure(
        'func',
        'funcPr',
        [],
        [emit.container('fName', expression.name), emit.container('e', expression.argument)]
      );
    case 'limit': {
      const localName = expression.position === 'lower' ? 'limLow' : 'limUpp';
      return emit.structure(
        localName,
        `${localName}Pr`,
        [],
        [emit.container('e', expression.base), emit.container('lim', expression.limit)]
      );
    }
    case 'accent':
      return emit.structure(
        'acc',
        'accPr',
        expression.character === DEFAULT_ACCENT_CHARACTER
          ? []
          : [emit.element('chr', expression.character)],
        [emit.container('e', expression.base)]
      );
    case 'groupCharacter':
      return emit.structure(
        'groupChr',
        'groupChrPr',
        [
          ...(expression.character === DEFAULT_GROUP_CHARACTER
            ? []
            : [emit.element('chr', expression.character)]),
          ...(expression.position === 'top' ? [emit.element('pos', 'top')] : []),
          ...(expression.verticalJustification === 'bottom' ? [emit.element('vertJc', 'bot')] : []),
        ],
        [emit.container('e', expression.base)]
      );
    case 'phantom': {
      const flags: [boolean, string][] = [
        [expression.zeroWidth, 'zeroWid'],
        [expression.zeroAscent, 'zeroAsc'],
        [expression.zeroDescent, 'zeroDesc'],
        [expression.transparent, 'transp'],
      ];
      return emit.structure(
        'phant',
        'phantPr',
        [
          ...(expression.show ? [] : [emit.element('show', '0')]),
          ...flags.filter(([on]) => on).map(([, name]) => emit.element(name, '1')),
        ],
        [emit.container('e', expression.body)]
      );
    }
  }
}

/** The child expressions of an argument structure, in source order. @internal */
export function argumentStructureChildren(
  expression: ArgumentStructure
): readonly EquationExpression[] {
  switch (expression.kind) {
    case 'equationArray':
      return expression.rows;
    case 'function':
      return [expression.name, expression.argument];
    case 'limit':
      return [expression.base, expression.limit];
    case 'accent':
    case 'groupCharacter':
      return [expression.base];
    case 'phantom':
      return [expression.body];
  }
}

/** True for the kinds that {@link emitArgumentStructure} writes. @internal */
export function isArgumentStructure(
  expression: EquationExpression
): expression is ArgumentStructure {
  switch (expression.kind) {
    case 'equationArray':
    case 'function':
    case 'limit':
    case 'accent':
    case 'groupCharacter':
    case 'phantom':
      return true;
    default:
      return false;
  }
}

/** The ampersand that separates the aligned parts of an equation array row (22.1.2.34). */
const ALIGNMENT_MARK = '&';

/** The leaves of `expression`, with nested rows opened. */
function leavesOf(expression: EquationExpression, leaves: EquationExpression[]): void {
  if (expression.kind === 'row') for (const item of expression.items) leavesOf(item, leaves);
  else leaves.push(expression);
}

/**
 * The parts of one equation array row, split at its ampersands. Each ampersand ends a part and
 * draws nothing. Text keeps its format; other structures stay whole in their part.
 */
/** @internal */
export function equationArrayParts(row: EquationExpression): EquationExpression[][] {
  const leaves: EquationExpression[] = [];
  leavesOf(row, leaves);
  const parts: EquationExpression[][] = [[]];
  for (const leaf of leaves) {
    if (leaf.kind !== 'text' || !leaf.value.includes(ALIGNMENT_MARK)) {
      parts[parts.length - 1]!.push(leaf);
      continue;
    }
    leaf.value.split(ALIGNMENT_MARK).forEach((value, index) => {
      if (index > 0) parts.push([]);
      if (value !== '') parts[parts.length - 1]!.push({ ...leaf, value });
    });
  }
  return parts;
}
