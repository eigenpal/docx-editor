// Bounded Office Math projection and compact linear-math conversion.
//
// OMML stays generic in the canonical tree. This module reads that preserved source into a
// small immutable expression tree and creates fresh generic OMML for supported user input.

import { XML_NAMESPACE_URI } from './ooxml-shared.ts';
import {
  equationControlColor,
  equationControlFontSizePt,
  equationRunFormat,
  equationMathChild as namedChild,
  equationMathChildren as namedChildren,
} from './omml-run-format.ts';
import {
  DEFAULT_DELIMITER_CHARACTERS,
  DELIMITER_CHARACTERS,
  delimiterCharacter,
  equationStructureHasControlProperties,
  isSupportedExpressionNode,
  mathOnOff,
  mathVal,
  naryFlag,
  naryOperator,
  naryProperty,
} from './omml-structure-support.ts';
import {
  cloneEquationControl,
  equationDefaultFormatting,
  equationSharedRunSizePt,
} from './omml-control-defaults.ts';
import { LinearMathError, parseLinearMathExpression } from './linear-math-parse.ts';
import {
  checkEquationExpression,
  sameEquationExpression,
  type EquationExpressionRejection,
} from './omml-expression-check.ts';
import { renderReversibleLinearMath } from './linear-math-render.ts';
import { keepSourceStructureProperties } from './omml-compact-properties.ts';
import { formatKey, formattedRunsOf } from './omml-formatted-runs.ts';
import {
  equationMatrixProperties,
  equationMatrixPropertyNodes,
  equationMatrixRows,
} from './omml-matrix.ts';
import type {
  OoxmlAttribute,
  OoxmlElement,
  OoxmlGenericElementNode,
  OoxmlNode,
  OoxmlNodeId,
} from './ooxml-tree.ts';

/** Office Math Markup Language namespace. */
export const OFFICE_MATH_NAMESPACE_URI =
  'http://schemas.openxmlformats.org/officeDocument/2006/math';

/**
 * Work limits for one equation. Past any of them, the equation shows its text instead.
 *
 * `maxNodes` counts OMML elements and text values. At 2048, a 16 by 16 matrix whose runs each
 * carry `w:rPr` font and italic properties draws, and the worst equation at the limit
 * (about 680 structures) still projects and lays out in tens of milliseconds
 * (`equation-limit-cost.test.ts`). `maxDepth` and `maxTextLength` bound nesting and the text
 * that a fallback collects.
 */
export const DEFAULT_OMML_LIMITS = Object.freeze({
  maxDepth: 24,
  maxNodes: 2048,
  maxTextLength: 512,
});

/** Shared work limits for untrusted OMML and linear-math input. */
export interface OmmlLimits {
  readonly maxDepth?: number;
  readonly maxNodes?: number;
  readonly maxTextLength?: number;
}

export type {
  EquationBoxEdges,
  EquationBoxStrikes,
  EquationControlSource,
  EquationExpression,
  EquationRunShading,
  EquationMatrixColumnGroup,
  EquationMatrixSpacing,
} from './omml-equation-expression.ts';
export { equationMatrixColumnJustification } from './omml-equation-expression.ts';
export type { EquationExpressionRejection } from './omml-expression-check.ts';
export { sameEquationExpression } from './omml-expression-check.ts';
import type { EquationControlSource, EquationExpression } from './omml-equation-expression.ts';

export interface OmmlEquationProjection {
  readonly sourceNodeId: OoxmlNodeId;
  readonly expression: EquationExpression;
  readonly fallbackText: string;
  readonly truncated: boolean;
  readonly visitedNodes: number;
  /**
   * The font size, in points, that every run of the equation shares through default run
   * properties (`w:sz`). Individual run sizes remain on their text expressions. Without a
   * shared size, structural spacing takes the size of the surrounding text.
   */
  readonly fontSizePt?: number;
}

/**
 * Canonical nodes are immutable and edits preserve untouched child identity.
 *
 * Cache the default projection by source identity. Typing beside an equation can relayout its
 * paragraph many times, but it must not walk the same bounded OMML tree twice per keystroke.
 * Weak keys release the projection with the document revision that owned the source node.
 */
const defaultProjectionCache = new WeakMap<OoxmlGenericElementNode, OmmlEquationProjection>();
const DEFAULT_LINEAR_CACHE_LIMIT = 64;
const defaultLinearMathCache = new Map<string, LinearMathParseResult>();
const reversibleLinearMathCache = new WeakMap<EquationExpression, string>();

/**
 * Why compact input is refused. `ragged-matrix`: the rows of a `■(…)` matrix hold different
 * numbers of cells. `matrix-size`: a matrix has more than 64 rows or 64 columns.
 */
export type LinearMathRejection =
  | 'empty'
  | 'invalid-syntax'
  | 'invalid-xml-text'
  | 'depth-limit'
  | 'node-limit'
  | 'text-limit'
  | 'ragged-matrix'
  | 'matrix-size';

export type LinearMathParseResult =
  | { readonly ok: true; readonly expression: EquationExpression }
  | { readonly ok: false; readonly reason: LinearMathRejection };

export type LinearMathOmmlResult =
  | {
      readonly ok: true;
      readonly expression: EquationExpression;
      readonly equation: OoxmlGenericElementNode;
    }
  | { readonly ok: false; readonly reason: LinearMathRejection };

/** Work limits with every default applied. @internal */
export interface ResolvedOmmlLimits {
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxTextLength: number;
}

function resolveLimits(limits: OmmlLimits | undefined): ResolvedOmmlLimits {
  const positiveInteger = (value: number | undefined, fallback: number): number =>
    Number.isSafeInteger(value) && value! > 0 ? value! : fallback;
  return {
    maxDepth: positiveInteger(limits?.maxDepth, DEFAULT_OMML_LIMITS.maxDepth),
    maxNodes: positiveInteger(limits?.maxNodes, DEFAULT_OMML_LIMITS.maxNodes),
    maxTextLength: positiveInteger(limits?.maxTextLength, DEFAULT_OMML_LIMITS.maxTextLength),
  };
}

function isMathElement(node: OoxmlNode, localName?: string): node is OoxmlGenericElementNode {
  return (
    node.kind === 'generic' &&
    node.namespaceUri === OFFICE_MATH_NAMESPACE_URI &&
    (localName === undefined || node.localName === localName)
  );
}

function frozenRow(children: readonly EquationExpression[]): EquationExpression {
  if (children.length === 1) return children[0]!;
  return Object.freeze({ kind: 'row', items: Object.freeze([...children]) });
}

function childrenOf(node: OoxmlElement): readonly OoxmlNode[] {
  return node.children;
}

interface ProjectionState {
  readonly limits: ResolvedOmmlLimits;
  /** Every `m:ctrlPr` of the equation is default, so structures carry no control mark. */
  readonly defaultControls?: boolean;
  /** Every run of the equation carries default `w:rPr`, so runs carry no format. */
  readonly defaultRuns?: boolean;
  visitedNodes: number;
  text: string;
  truncated: boolean;
}

function appendProjectionText(state: ProjectionState, value: string): string {
  const room = state.limits.maxTextLength - state.text.length;
  if (room <= 0) {
    if (value.length > 0) state.truncated = true;
    return '';
  }
  const accepted = value.slice(0, room);
  state.text += accepted;
  if (accepted.length !== value.length) state.truncated = true;
  return accepted;
}

function enterProjectionNode(state: ProjectionState, depth: number): boolean {
  if (depth > state.limits.maxDepth || state.visitedNodes >= state.limits.maxNodes) {
    state.truncated = true;
    return false;
  }
  state.visitedNodes += 1;
  return true;
}

function fallbackOf(node: OoxmlNode, state: ProjectionState, depth: number): EquationExpression {
  const start = state.text.length;
  collectFallbackText(node, state, depth);
  const text = state.text.slice(start);
  return Object.freeze({ kind: 'fallback', text: text || (state.truncated ? '…' : '') });
}

function collectFallbackText(node: OoxmlNode, state: ProjectionState, depth: number): void {
  if (!enterProjectionNode(state, depth)) return;
  if (node.kind === 'textValue') {
    appendProjectionText(state, node.value);
    return;
  }
  // The operator of an n-ary structure and the characters of a delimiter are properties, not
  // text, but they are drawn.
  if (isMathElement(node, 'nary')) appendProjectionText(state, naryOperator(node));
  const delimiter = isMathElement(node, 'd') ? node : null;
  if (delimiter) appendProjectionText(state, delimiterCharacter(delimiter, 'begChr'));
  let argument = 0;
  for (const child of childrenOf(node)) {
    if (delimiter && isMathElement(child, 'e') && argument++ > 0)
      appendProjectionText(state, delimiterCharacter(delimiter, 'sepChr'));
    collectFallbackText(child, state, depth + 1);
    if (state.truncated && state.text.length >= state.limits.maxTextLength) return;
  }
  if (delimiter) appendProjectionText(state, delimiterCharacter(delimiter, 'endChr'));
}

function projectContainer(
  node: OoxmlGenericElementNode,
  state: ProjectionState,
  depth: number,
  skipLocalName?: string
): EquationExpression {
  const expressions: EquationExpression[] = [];
  for (const child of childrenOf(node)) {
    if (skipLocalName && isMathElement(child, skipLocalName)) continue;
    expressions.push(projectNode(child, state, depth + 1));
  }
  return frozenRow(expressions);
}

function controlSource(
  node: OoxmlGenericElementNode,
  propertyName: string,
  state: ProjectionState
): EquationControlSource {
  const property = namedChild(node, propertyName);
  const control = property ? namedChild(property, 'ctrlPr') : null;
  const controlFontSizePt = control ? equationControlFontSizePt(control) : undefined;
  const controlColor = control ? equationControlColor(control) : undefined;
  return {
    ...(!state.defaultControls && equationStructureHasControlProperties(node, propertyName)
      ? { controlProperties: true as const }
      : {}),
    ...(controlFontSizePt === undefined ? {} : { controlFontSizePt }),
    ...(controlColor === undefined ? {} : { controlColor }),
  };
}

function projectStructured(
  node: OoxmlGenericElementNode,
  state: ProjectionState,
  depth: number
): EquationExpression | null {
  if (!isSupportedExpressionNode(node)) return null;
  if (node.localName === 'bar') {
    const property = namedChild(node, 'barPr');
    const position = property ? namedChild(property, 'pos') : null;
    return Object.freeze({
      kind: 'bar',
      body: projectContainer(namedChildren(node, 'e')[0]!, state, depth + 1),
      position: position && mathVal(position) === 'top' ? 'top' : 'bottom',
      ...controlSource(node, 'barPr', state),
    });
  }
  if (node.localName === 'borderBox') {
    const property = namedChild(node, 'borderBoxPr');
    const flag = (name: string) => (property ? mathOnOff(namedChild(property, name)) : false);
    return Object.freeze({
      kind: 'borderBox',
      body: projectContainer(namedChildren(node, 'e')[0]!, state, depth + 1),
      hidden: Object.freeze({
        top: flag('hideTop'),
        bottom: flag('hideBot'),
        left: flag('hideLeft'),
        right: flag('hideRight'),
      }),
      strikes: Object.freeze({
        horizontal: flag('strikeH'),
        vertical: flag('strikeV'),
        bottomLeftToTopRight: flag('strikeBLTR'),
        topLeftToBottomRight: flag('strikeTLBR'),
      }),
      ...controlSource(node, 'borderBoxPr', state),
    });
  }
  if (node.localName === 'd') {
    // The characters join the projected text in drawing order, as the fallback scan reads them.
    const opening = delimiterCharacter(node, 'begChr');
    const separator = delimiterCharacter(node, 'sepChr');
    const closing = delimiterCharacter(node, 'endChr');
    const property = namedChild(node, 'dPr');
    const grow = property ? namedChild(property, 'grow') : null;
    const shape = property ? namedChild(property, 'shp') : null;
    appendProjectionText(state, opening);
    const items = namedChildren(node, 'e').map((argument, index) => {
      if (index > 0) appendProjectionText(state, separator);
      return projectContainer(argument, state, depth + 1);
    });
    appendProjectionText(state, closing);
    return Object.freeze({
      kind: 'delimiter',
      opening,
      closing,
      separator,
      items: Object.freeze(items),
      grow: grow === null || mathOnOff(grow),
      shape: shape && mathVal(shape) === 'match' ? 'match' : 'centered',
      ...controlSource(node, 'dPr', state),
    });
  }
  if (node.localName === 'm') {
    // Cells join the projected text row by row, as the fallback scan reads them.
    const rows = equationMatrixRows(node).map((cells) =>
      Object.freeze(cells.map((cell) => projectContainer(cell, state, depth + 2)))
    );
    return Object.freeze({
      kind: 'matrix',
      rows: Object.freeze(rows),
      ...equationMatrixProperties(node),
      ...controlSource(node, 'mPr', state),
    });
  }
  if (node.localName === 'f') {
    const numerator = namedChild(node, 'num');
    const denominator = namedChild(node, 'den');
    if (!numerator || !denominator) return null;
    return Object.freeze({
      kind: 'fraction',
      numerator: projectContainer(numerator, state, depth + 1),
      denominator: projectContainer(denominator, state, depth + 1),
      ...controlSource(node, 'fPr', state),
    });
  }
  if (node.localName === 'rad') {
    const radicand = namedChild(node, 'e');
    if (!radicand) return null;
    const degree = namedChild(node, 'deg');
    const projectedDegree =
      degree && childrenOf(degree).length > 0
        ? projectContainer(degree, state, depth + 1)
        : undefined;
    return Object.freeze({
      kind: 'radical',
      radicand: projectContainer(radicand, state, depth + 1),
      ...(projectedDegree === undefined ? {} : { degree: projectedDegree }),
      ...controlSource(node, 'radPr', state),
    });
  }
  if (node.localName === 'sSup' || node.localName === 'sSub' || node.localName === 'sSubSup') {
    const base = namedChild(node, 'e');
    const subscript = node.localName === 'sSup' ? null : namedChild(node, 'sub');
    const superscript = node.localName === 'sSub' ? null : namedChild(node, 'sup');
    if (
      !base ||
      (node.localName !== 'sSup' && !subscript) ||
      (node.localName !== 'sSub' && !superscript)
    ) {
      return null;
    }
    return Object.freeze({
      kind: 'script',
      base: projectContainer(base, state, depth + 1),
      ...(subscript ? { subscript: projectContainer(subscript, state, depth + 1) } : {}),
      ...(superscript ? { superscript: projectContainer(superscript, state, depth + 1) } : {}),
      ...controlSource(node, `${node.localName}Pr`, state),
    });
  }
  if (node.localName === 'nary') {
    const body = namedChild(node, 'e');
    if (!body) return null;
    const lower = namedChild(node, 'sub');
    const upper = namedChild(node, 'sup');
    const limitLocation = naryProperty(node, 'limLoc');
    // A hidden limit (`m:subHide`, `m:supHide`) keeps its source content. Layout decides
    // where that content draws.
    return Object.freeze({
      kind: 'nary',
      operator: appendProjectionText(state, naryOperator(node)),
      body: projectContainer(body, state, depth + 1),
      ...(lower && childrenOf(lower).length > 0
        ? { lowerLimit: projectContainer(lower, state, depth + 1) }
        : {}),
      ...(upper && childrenOf(upper).length > 0
        ? { upperLimit: projectContainer(upper, state, depth + 1) }
        : {}),
      ...(limitLocation === 'undOvr' || limitLocation === 'subSup' ? { limitLocation } : {}),
      ...(naryFlag(node, 'grow') ? { grow: true as const } : {}),
      ...(naryFlag(node, 'subHide') ? { lowerLimitHidden: true as const } : {}),
      ...(naryFlag(node, 'supHide') ? { upperLimitHidden: true as const } : {}),
      ...controlSource(node, 'naryPr', state),
    });
  }
  return null;
}

function projectNode(node: OoxmlNode, state: ProjectionState, depth: number): EquationExpression {
  if (!enterProjectionNode(state, depth)) {
    return Object.freeze({ kind: 'fallback', text: '…' });
  }
  if (node.kind === 'textValue') {
    return Object.freeze({ kind: 'text', value: appendProjectionText(state, node.value) });
  }
  if (!isMathElement(node)) return fallbackOf(node, state, depth + 1);
  if (node.localName === 'oMath') {
    return projectContainer(node, state, depth);
  }
  if (node.localName === 'r') {
    if (!isSupportedExpressionNode(node)) return fallbackOf(node, state, depth + 1);
    // Default properties stay reversible because replacement writes them back. Their size
    // still belongs to each run, including inside a display with differently sized equations.
    const sourceFormat = equationRunFormat(node)!;
    const format = state.defaultRuns ? {} : sourceFormat;
    return frozenRow(
      namedChildren(node, 't').map((text) => {
        const projected = projectContainer(text, state, depth + 1);
        const formatted = (value: EquationExpression): EquationExpression =>
          value.kind === 'text'
            ? Object.freeze({
                ...value,
                ...(!state.defaultRuns || sourceFormat.fontSizePt === undefined
                  ? {}
                  : { fontSizePt: sourceFormat.fontSizePt }),
                ...(Object.keys(format).length ? { format } : {}),
              })
            : value;
        return projected.kind === 'row'
          ? frozenRow(projected.items.map(formatted))
          : formatted(projected);
      })
    );
  }
  if (node.localName === 't') {
    return isSupportedExpressionNode(node)
      ? projectContainer(node, state, depth)
      : fallbackOf(node, state, depth + 1);
  }
  const structured = projectStructured(node, state, depth);
  return structured ?? fallbackOf(node, state, depth + 1);
}

/**
 * Project one preserved `m:oMath` generic node without changing its canonical source.
 */
export function projectOmmlEquation(
  node: OoxmlNode,
  limits?: OmmlLimits
): OmmlEquationProjection | null {
  if (!isMathElement(node, 'oMath')) return null;
  const cached = limits === undefined ? defaultProjectionCache.get(node) : undefined;
  if (cached) return cached;
  const publish = (projection: OmmlEquationProjection): OmmlEquationProjection => {
    if (limits === undefined) defaultProjectionCache.set(node, projection);
    return projection;
  };
  const resolved = resolveLimits(limits);
  const scan: ProjectionState = {
    limits: resolved,
    visitedNodes: 0,
    text: '',
    truncated: false,
  };
  collectFallbackText(node, scan, 1);
  const fallbackText = scan.text + (scan.truncated ? '…' : '');
  if (scan.truncated) {
    return publish(
      Object.freeze({
        sourceNodeId: node.id,
        expression: Object.freeze({ kind: 'fallback', text: fallbackText || '…' }),
        fallbackText,
        truncated: true,
        visitedNodes: scan.visitedNodes,
      })
    );
  }
  // The preflight proves the complete source is within each work limit. The structured pass
  // can revisit wrappers while it maps their roles, but it cannot discover more source nodes.
  const defaults = equationDefaultFormatting(node, resolved.maxNodes, resolved.maxDepth);
  const state: ProjectionState = {
    limits: { ...resolved, maxNodes: Number.MAX_SAFE_INTEGER },
    defaultControls: defaults.controls.kind === 'default',
    defaultRuns: defaults.runs.kind === 'default',
    visitedNodes: 0,
    text: '',
    truncated: false,
  };
  const expression = projectNode(node, state, 1);
  const fontSizePt = equationSharedRunSizePt(node, resolved.maxNodes, resolved.maxDepth);
  if (state.truncated) {
    const structuredFallback = state.text + '…';
    return publish(
      Object.freeze({
        sourceNodeId: node.id,
        expression: Object.freeze({ kind: 'fallback', text: structuredFallback }),
        fallbackText: structuredFallback,
        truncated: true,
        visitedNodes: scan.visitedNodes,
      })
    );
  }
  return publish(
    Object.freeze({
      sourceNodeId: node.id,
      expression,
      fallbackText,
      truncated: false,
      visitedNodes: scan.visitedNodes,
      ...(fontSizePt === undefined ? {} : { fontSizePt }),
    })
  );
}

/** Parse the supported compact linear-math subset with fixed work limits. */
export function parseLinearMath(input: string, limits?: OmmlLimits): LinearMathParseResult {
  const cacheable = limits === undefined && input.length <= DEFAULT_OMML_LIMITS.maxTextLength;
  const cached = cacheable ? defaultLinearMathCache.get(input) : undefined;
  if (cached) return cached;
  let result: LinearMathParseResult;
  try {
    result = Object.freeze({
      ok: true,
      expression: parseLinearMathExpression(input, resolveLimits(limits)),
    });
  } catch (error) {
    result = Object.freeze({
      ok: false,
      reason: error instanceof LinearMathError ? error.reason : 'invalid-syntax',
    });
  }
  if (cacheable) {
    if (defaultLinearMathCache.size >= DEFAULT_LINEAR_CACHE_LIMIT) {
      const oldest = defaultLinearMathCache.keys().next().value;
      if (oldest !== undefined) defaultLinearMathCache.delete(oldest);
    }
    defaultLinearMathCache.set(input, result);
  }
  return result;
}

/**
 * Convert a projected expression into reversible compact syntax.
 *
 * Returns an empty string when parsing the result would change the projected meaning.
 */
export function equationExpressionToLinearMath(expression: EquationExpression): string {
  const cached = reversibleLinearMathCache.get(expression);
  if (cached !== undefined) return cached;
  const linear = renderReversibleLinearMath(expression, parseLinearMath);
  reversibleLinearMathCache.set(expression, linear);
  return linear;
}

type NextNodeId = () => string;

/** What emitted nodes need: fresh ids, and the default properties to write back. */
interface EmitContext {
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
          structureProperties('fPr', [], context),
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
function ommlEquationFromExpression(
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

/**
 * Write `expression` as a fresh canonical `m:oMath`, with no control or run properties. Each
 * structure writes the properties that its expression carries, such as the `m:mPr` of a
 * matrix. Compact replacement writes parsed input through the same emitter; this entry writes
 * any projected expression, so tests can prove that reading and writing agree. The caller
 * supplies the part-scoped fresh ID allocator. @internal
 */
export function equationExpressionToOmml(
  expression: EquationExpression,
  nextId: NextNodeId
): OoxmlGenericElementNode {
  return ommlEquationFromExpression(expression, {
    nextId,
    control: null,
    runProperties: null,
    sourceLimitLocation: true,
  });
}

/**
 * Which limit the written OMML passes when its projection stops: depth (from the `m:oMath`
 * at 1), element count, or else the text that the projection collects.
 */
function writtenLimitReason(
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

/** The result of writing a supplied expression as OMML. */
export type EquationExpressionOmmlResult =
  | {
      readonly ok: true;
      readonly equation: OoxmlGenericElementNode;
      /** The frozen plain copy of the input that was checked and written. */
      readonly expression: EquationExpression;
    }
  | { readonly ok: false; readonly reason: EquationExpressionRejection };

/**
 * Generate the OMML that replaces `replacing` from a supplied expression, such as one that a
 * caller read from an equation and changed.
 *
 * The value is untrusted: a bounded walk checks its shape, its strings, and its size first.
 * The written OMML must then read back as the same expression, so nothing in the input is
 * dropped or changed silently; otherwise the result is `unwritable`. Default control and run
 * formatting of `replacing` carries over, as for compact replacement.
 *
 * @internal
 */
export function equationExpressionReplacementOmml(
  expression: unknown,
  nextId: NextNodeId,
  replacing: OoxmlNode | null,
  limits?: OmmlLimits
): EquationExpressionOmmlResult {
  const resolved = resolveLimits(limits);
  const checked = checkEquationExpression(expression, resolved);
  if (!checked.ok) return Object.freeze({ ok: false, reason: checked.reason });
  const input = checked.expression;
  const defaults = replacing
    ? equationDefaultFormatting(replacing, resolved.maxNodes, resolved.maxDepth)
    : null;
  let equation: OoxmlGenericElementNode;
  try {
    equation = ommlEquationFromExpression(input, {
      nextId,
      control: defaults?.controls.kind === 'default' ? defaults.controls.control : null,
      runProperties: defaults?.runs.kind === 'default' ? defaults.runs.properties : null,
      sourceLimitLocation: true,
      ...(replacing ? { formattedRuns: formattedRunsOf(replacing, resolved) } : {}),
    });
  } catch {
    // A field of a type that the walk does not check (a matrix column group that is not a
    // record, for example) stops the writer; the input is then not an expression.
    return Object.freeze({ ok: false, reason: 'invalid-expression' });
  }
  const projection = projectOmmlEquation(equation, resolved);
  if (!projection || projection.truncated) {
    return Object.freeze({ ok: false, reason: writtenLimitReason(equation, resolved) });
  }
  if (!sameEquationExpression(input, projection.expression)) {
    return Object.freeze({ ok: false, reason: 'unwritable' });
  }
  // Property markup of `replacing` that means the same values stays. It adds elements, so the
  // limits are checked again on the result that the store writes.
  if (!replacing) return Object.freeze({ ok: true, equation, expression: input });
  const kept = keepSourceStructureProperties(equation, replacing, nextId, false);
  const keptProjection = kept === equation ? projection : projectOmmlEquation(kept, resolved);
  if (!keptProjection || keptProjection.truncated) {
    return Object.freeze({ ok: false, reason: writtenLimitReason(kept, resolved) });
  }
  return Object.freeze({ ok: true, equation: kept, expression: input });
}

/** Parse compact linear math and generate fresh canonical OMML in one bounded operation. */
export function linearMathToOmml(
  input: string,
  nextId: NextNodeId,
  limits?: OmmlLimits
): LinearMathOmmlResult {
  return linearMathReplacementOmml(input, nextId, null, limits);
}

/**
 * Generate the OMML that replaces `replacing`, an existing `m:oMath`. When every `m:ctrlPr`
 * in it holds only default formatting, each emitted structure receives a copy of its first
 * `m:ctrlPr`. When every run in it carries default `w:rPr`, each emitted run receives a copy
 * of its first run's `w:rPr`. Otherwise the result matches {@link linearMathToOmml}.
 *
 * @internal
 */
export function linearMathReplacementOmml(
  input: string,
  nextId: NextNodeId,
  replacing: OoxmlNode | null,
  limits?: OmmlLimits
): LinearMathOmmlResult {
  const parsed = parseLinearMath(input, limits);
  if (!parsed.ok) return parsed;
  const resolved = resolveLimits(limits);
  const defaults = replacing
    ? equationDefaultFormatting(replacing, resolved.maxNodes, resolved.maxDepth)
    : null;
  const context: EmitContext = {
    nextId,
    control: defaults?.controls.kind === 'default' ? defaults.controls.control : null,
    runProperties: defaults?.runs.kind === 'default' ? defaults.runs.properties : null,
  };
  const generated = ommlEquationFromExpression(parsed.expression, context);
  // Default property markup of the replaced equation stays (`omml-compact-properties.ts`).
  const equation = replacing
    ? keepSourceStructureProperties(generated, replacing, nextId, true)
    : generated;
  // Carried run and control formatting adds elements to every run and structure, so short
  // text can still write more OMML than the projection reads. Such a write would show only
  // its text fallback, so it is refused with the limit that it passes, as for an expression.
  const projection = projectOmmlEquation(equation, resolved);
  if (!projection || projection.truncated) {
    return Object.freeze({ ok: false, reason: writtenLimitReason(equation, resolved) });
  }
  return Object.freeze({ ok: true, expression: parsed.expression, equation });
}
