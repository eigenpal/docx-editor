// Writes an `EquationExpression` as fresh canonical OMML (ECMA-376 Part 1, 22.1.2). The
// projection in `omml-equation.ts` reads the result back to confirm that nothing changed.

import { XML_NAMESPACE_URI } from './ooxml-shared.ts';
import { cloneEquationControl } from './omml-control-defaults.ts';
import type { EquationExpression } from './omml-equation-expression.ts';
import { emitArgumentStructure } from './omml-equation-structures.ts';
import { formatKey } from './omml-formatted-runs.ts';
import { equationMatrixPropertyNodes } from './omml-matrix.ts';
import { DEFAULT_DELIMITER_CHARACTERS, DELIMITER_CHARACTERS } from './omml-structure-support.ts';
import type {
  OoxmlAttribute,
  OoxmlElement,
  OoxmlGenericElementNode,
  OoxmlNode,
} from './ooxml-tree.ts';

const OFFICE_MATH_NAMESPACE_URI = 'http://schemas.openxmlformats.org/officeDocument/2006/math';

/** The part-scoped fresh id allocator. @internal */
export type NextNodeId = () => string;

/** What emitted nodes need: fresh ids, and the default properties to write back. */
/** @internal */
export interface EmitContext {
  readonly nextId: NextNodeId;
  /** The `m:ctrlPr` written on each emitted structure. */
  readonly control: OoxmlGenericElementNode | null;
  /** The `w:rPr` written on each emitted run. */
  readonly runProperties: OoxmlElement | null;
  /**
   * Write `m:limLoc` only where the expression names it. Compact text names no location, so
   * compact replacement leaves this off and writes `undOvr`, the location it draws.
   */
  readonly sourceLimitLocation?: true;
  /**
   * Run properties of the replaced equation by the `format` they mean (see {@link formatKey}).
   * A text expression with a `format` takes a copy of the properties of a run that has it.
   */
  readonly formattedRuns?: ReadonlyMap<string, readonly OoxmlNode[]>;
}

function mathAttribute(localName: string, value: string): OoxmlAttribute {
  return Object.freeze({
    kind: 'genericExtension',
    namespaceUri: OFFICE_MATH_NAMESPACE_URI,
    localName,
    prefix: 'm',
    value,
  });
}

function textValue(value: string, nextId: NextNodeId): OoxmlNode {
  return Object.freeze({ id: nextId(), kind: 'textValue', value });
}

function textAttributes(value: string): readonly OoxmlAttribute[] {
  return /^\s|\s$/.test(value)
    ? [
        Object.freeze({
          kind: 'xmlSpace',
          namespaceUri: XML_NAMESPACE_URI,
          localName: 'space',
          prefix: 'xml',
          value: 'preserve',
        }),
      ]
    : [];
}

function mathElement(
  localName: string,
  children: readonly OoxmlNode[],
  nextId: NextNodeId,
  attributes: readonly OoxmlAttribute[] = []
): OoxmlGenericElementNode {
  return Object.freeze({
    id: nextId(),
    kind: 'generic',
    namespaceUri: OFFICE_MATH_NAMESPACE_URI,
    localName,
    prefix: 'm',
    namespaceBindings: Object.freeze([]),
    attributes: Object.freeze([...attributes]),
    children: Object.freeze([...children]),
  });
}

/**
 * The property element of one emitted structure. `m:ctrlPr` is the last child in schema
 * order. Null when the structure needs no properties at all.
 */
function structureProperties(
  localName: string,
  properties: readonly OoxmlNode[],
  context: EmitContext
): OoxmlGenericElementNode | null {
  const control = context.control ? [cloneEquationControl(context.control, context.nextId)] : [];
  if (properties.length === 0 && control.length === 0) return null;
  return mathElement(localName, [...properties, ...control], context.nextId);
}

function structure(
  localName: string,
  properties: OoxmlGenericElementNode | null,
  children: readonly OoxmlNode[],
  context: EmitContext
): OoxmlGenericElementNode {
  return mathElement(localName, properties ? [properties, ...children] : children, context.nextId);
}

/** One emitted run. Schema order puts `w:rPr` (after any `m:rPr`) before `m:t`. */
function textRun(value: string, context: EmitContext, format?: object): OoxmlNode {
  const { nextId, runProperties } = context;
  // A formatted text takes the run properties of a source run with the same format; the
  // read-back check then confirms that the written run means that format.
  const source = format ? context.formattedRuns?.get(formatKey(format)) : undefined;
  const properties = source
    ? source.map((child) =>
        child.kind === 'textValue' ? child : cloneEquationControl(child, nextId)
      )
    : runProperties
      ? [cloneEquationControl(runProperties, nextId)]
      : [];
  return mathElement(
    'r',
    [...properties, mathElement('t', [textValue(value, nextId)], nextId, textAttributes(value))],
    nextId
  );
}

function expressionNodes(
  expression: EquationExpression,
  context: EmitContext
): readonly OoxmlNode[] {
  const { nextId } = context;
  const container = (localName: string, value: EquationExpression | undefined): OoxmlNode =>
    mathElement(localName, value ? expressionNodes(value, context) : [], nextId);
  switch (expression.kind) {
    case 'row':
      return expression.items.flatMap((child) => expressionNodes(child, context));
    case 'text':
      return [textRun(expression.value, context, expression.format)];
    case 'fallback':
      return [textRun(expression.text, context)];
    case 'bar': {
      const position = mathElement('pos', [], nextId, [
        mathAttribute('val', expression.position === 'top' ? 'top' : 'bot'),
      ]);
      return [
        structure(
          'bar',
          structureProperties('barPr', [position], context),
          [container('e', expression.body)],
          context
        ),
      ];
    }
    case 'borderBox': {
      const on = (localName: string) =>
        mathElement(localName, [], nextId, [mathAttribute('val', '1')]);
      const flags: [boolean, string][] = [
        [expression.hidden.top, 'hideTop'],
        [expression.hidden.bottom, 'hideBot'],
        [expression.hidden.left, 'hideLeft'],
        [expression.hidden.right, 'hideRight'],
        [expression.strikes.horizontal, 'strikeH'],
        [expression.strikes.vertical, 'strikeV'],
        [expression.strikes.bottomLeftToTopRight, 'strikeBLTR'],
        [expression.strikes.topLeftToBottomRight, 'strikeTLBR'],
      ];
      const properties = flags.filter(([set]) => set).map(([, name]) => on(name));
      return [
        structure(
          'borderBox',
          structureProperties('borderBoxPr', properties, context),
          [container('e', expression.body)],
          context
        ),
      ];
    }
    case 'delimiter': {
      const value = (localName: string, val: string) =>
        mathElement(localName, [], nextId, [mathAttribute('val', val)]);
      const { opening: begChr, separator: sepChr, closing: endChr } = expression;
      const characters = { begChr, sepChr, endChr };
      const properties = [
        ...DELIMITER_CHARACTERS.filter(
          (name) => characters[name] !== DEFAULT_DELIMITER_CHARACTERS[name]
        ).map((name) => value(name, characters[name])),
        ...(expression.grow ? [] : [value('grow', '0')]),
        ...(expression.shape === 'match' ? [value('shp', 'match')] : []),
      ];
      return [
        structure(
          'd',
          structureProperties('dPr', properties, context),
          expression.items.map((item) => container('e', item)),
          context
        ),
      ];
    }
    case 'matrix': {
      const element = (localName: string, children: readonly OoxmlNode[] = [], val?: string) =>
        mathElement(
          localName,
          children,
          nextId,
          val === undefined ? [] : [mathAttribute('val', val)]
        );
      const rows = expression.rows.map((cells) =>
        element(
          'mr',
          cells.map((cell) => container('e', cell))
        )
      );
      const properties = equationMatrixPropertyNodes(expression, element);
      return [structure('m', structureProperties('mPr', properties, context), rows, context)];
    }
    case 'fraction':
      return [
        structure(
          'f',
          structureProperties(
            'fPr',
            expression.type
              ? [mathElement('type', [], nextId, [mathAttribute('val', expression.type)])]
              : [],
            context
          ),
          [container('num', expression.numerator), container('den', expression.denominator)],
          context
        ),
      ];
    case 'radical':
      return [
        structure(
          'rad',
          structureProperties('radPr', [], context),
          [container('deg', expression.degree), container('e', expression.radicand)],
          context
        ),
      ];
    case 'script': {
      const both = expression.subscript !== undefined && expression.superscript !== undefined;
      const superscript = expression.superscript !== undefined;
      const localName = both ? 'sSubSup' : superscript ? 'sSup' : 'sSub';
      const properties = structureProperties(`${localName}Pr`, [], context);
      const base = container('e', expression.base);
      const scripts = both
        ? [container('sub', expression.subscript), container('sup', expression.superscript)]
        : [
            container(
              superscript ? 'sup' : 'sub',
              superscript ? expression.superscript : expression.subscript
            ),
          ];
      return [structure(localName, properties, [base, ...scripts], context)];
    }
    case 'equationArray':
    case 'function':
    case 'limit':
    case 'accent':
    case 'groupCharacter':
    case 'phantom':
      return [
        emitArgumentStructure(expression, {
          element: (localName, val) =>
            mathElement(
              localName,
              [],
              nextId,
              val === undefined ? [] : [mathAttribute('val', val)]
            ),
          container,
          structure: (localName, propertyName, properties, children) =>
            structure(
              localName,
              structureProperties(propertyName, properties, context),
              children,
              context
            ),
        }),
      ];
    case 'nary': {
      const location =
        expression.limitLocation ?? (context.sourceLimitLocation ? undefined : 'undOvr');
      const properties = [
        mathElement('chr', [], nextId, [mathAttribute('val', expression.operator)]),
        ...(location ? [mathElement('limLoc', [], nextId, [mathAttribute('val', location)])] : []),
      ];
      return [
        structure(
          'nary',
          structureProperties('naryPr', properties, context),
          [
            container('sub', expression.lowerLimit),
            container('sup', expression.upperLimit),
            container('e', expression.body),
          ],
          context
        ),
      ];
    }
  }
}

/**
 * Build a canonical `m:oMath` tree. The caller supplies the part-scoped fresh ID allocator.
 */
/** @internal */
export function ommlEquationFromExpression(
  expression: EquationExpression,
  context: EmitContext
): OoxmlGenericElementNode {
  const equation = mathElement('oMath', expressionNodes(expression, context), context.nextId);
  return Object.freeze({
    ...equation,
    namespaceBindings: Object.freeze([
      Object.freeze({ prefix: 'm', namespaceUri: OFFICE_MATH_NAMESPACE_URI }),
    ]),
  });
}
