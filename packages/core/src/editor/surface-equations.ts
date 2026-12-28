// Atomic OMML reads and writes for the paginated surface.

import { isUnsupportedComponentTarget } from '../output/unsupported-elements.ts';
import type { TreeApplyResult, TreeDocxSessionView } from '@docx-editor.dev/core/binding';
import type { SemanticPosition, SemanticSelection } from '@docx-editor.dev/core/layout';
import {
  OFFICE_MATH_NAMESPACE_URI,
  equationExpressionReplacementOmml,
  equationExpressionToLinearMath,
  equationLinearMathLimit,
  equationsOfAtom,
  findNode,
  parentNodeOf as parentOf,
  linearMathReplacementOmml,
  projectOmmlEquation,
  sameEquationExpression,
  segmentsOf,
  type OoxmlNode,
  type OoxmlParagraphNode,
  type OoxmlPart,
  type StoryScope,
  type EquationExpression,
  type EquationExpressionRejection,
  type TreeDocOp,
} from '@docx-editor.dev/core/store';
import { isElementNode } from './host-realm.ts';
import {
  COMPACT_FORM_TOO_LARGE_REFUSAL,
  COMPACT_SIZE_REFUSAL,
  COMPACT_SYNTAX_REFUSAL,
  COMPACT_TEXT_REFUSAL,
  MATRIX_RAGGED_REFUSAL,
  MATRIX_SIZE_REFUSAL,
  compactStructureRefusal,
} from './surface-equation-compact-reasons.ts';

const SUGGESTING_EQUATION_REFUSAL = 'equation replacement is not supported in suggesting mode';
const SUGGESTING_DISPLAY_REFUSAL =
  'in suggesting mode, remove the whole equation block rather than one equation';
const paragraphEquationCache = new WeakMap<OoxmlParagraphNode, readonly SurfaceEquation[]>();
const sourcePreservingEquations = new WeakSet<SurfaceEquation>();
/**
 * Compact text spells fractions, radicals, scripts, and sums only. An equation in the editable
 * subset with no such spelling (an integral, for example) would open as an empty field, and
 * text applied there would replace it, so replacement is refused with this reason.
 */
const NO_LINEAR_FORM_EQUATION_REFUSAL = 'compact linear text cannot spell this equation';
const SOURCE_FORMAT_EQUATION_REFUSAL =
  'compact linear editing cannot preserve this equation source formatting';

/** One addressable inline equation and its compact editable projection. */
export interface SurfaceEquation {
  readonly id: string;
  readonly paragraphId: string;
  readonly start: number;
  readonly end: number;
  readonly linear: string;
  readonly fallbackText: string;
  /** True when every source construct belongs to the editable subset. */
  readonly supported: boolean;
  /**
   * The projected expression of the equation. Change it and pass it to
   * `EquationOps.applyEquation` to write structures that compact text cannot spell, such as
   * a matrix with spacing. It is a `fallback` when the equation is outside the projected subset.
   */
  readonly expression: EquationExpression;
}

/** A user click on one painted equation. */
export interface EquationActivation {
  readonly equation: SurfaceEquation;
  readonly rect: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
}

function equationsInParagraph(part: OoxmlPart, paragraphId: string): readonly SurfaceEquation[] {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return [];
  const cached = paragraphEquationCache.get(paragraph);
  if (cached) return cached;
  const equations: SurfaceEquation[] = [];
  for (const segment of segmentsOf(paragraph)) {
    // A display atom shares its one offset between its equations.
    for (const node of equationsOfAtom(segment.node)) {
      const projection = projectOmmlEquation(node);
      if (!projection) continue;
      const equation = Object.freeze({
        id: node.id,
        paragraphId,
        start: segment.start,
        end: segment.end,
        linear: equationExpressionToLinearMath(projection.expression),
        fallbackText: projection.fallbackText,
        supported: expressionIsSupported(projection.expression),
        expression: projection.expression,
      });
      if (expressionNeedsSourcePreservation(projection.expression)) {
        sourcePreservingEquations.add(equation);
      }
      equations.push(equation);
    }
  }
  const result = Object.freeze(equations);
  paragraphEquationCache.set(paragraph, result);
  return result;
}

/**
 * The plain-text spelling of the equation atom at a paragraph offset: its linear form,
 * with the equations of one display separated by spaces. Null when no equation sits there.
 */
export function equationPlainText(
  part: OoxmlPart,
  paragraphId: string,
  offset: number
): string | null {
  const here = equationsInParagraph(part, paragraphId).filter(
    (equation) => equation.start === offset
  );
  if (here.length === 0) return null;
  return here.map((equation) => equation.linear || equation.fallbackText).join(' ');
}

function hasControlProperties(expression: EquationExpression): boolean {
  return 'controlProperties' in expression && expression.controlProperties === true;
}

function expressionNeedsSourcePreservation(expression: EquationExpression): boolean {
  if (hasControlProperties(expression)) return true;
  switch (expression.kind) {
    case 'bar':
    case 'borderBox':
    // These structures have no compact syntax.
    case 'equationArray':
    case 'function':
    case 'limit':
    case 'accent':
    case 'groupCharacter':
    case 'phantom':
      return true;
    case 'delimiter':
    case 'matrix':
      // A matrix with default properties, alone or in one fence pair, has compact syntax.
      return equationExpressionToLinearMath(expression) === '';
    case 'text':
      return expression.format !== undefined;
    case 'fallback':
      return false;
    case 'row':
      return expression.items.some(expressionNeedsSourcePreservation);
    case 'fraction':
      return (
        expression.type !== undefined ||
        expressionNeedsSourcePreservation(expression.numerator) ||
        expressionNeedsSourcePreservation(expression.denominator)
      );
    case 'radical':
      return (
        expressionNeedsSourcePreservation(expression.radicand) ||
        (expression.degree !== undefined && expressionNeedsSourcePreservation(expression.degree))
      );
    case 'script':
      return (
        expressionNeedsSourcePreservation(expression.base) ||
        (expression.subscript !== undefined &&
          expressionNeedsSourcePreservation(expression.subscript)) ||
        (expression.superscript !== undefined &&
          expressionNeedsSourcePreservation(expression.superscript))
      );
    case 'nary':
      return (
        expression.limitLocation === 'subSup' ||
        expression.grow === true ||
        expression.lowerLimitHidden === true ||
        expression.upperLimitHidden === true ||
        expressionNeedsSourcePreservation(expression.body) ||
        (expression.lowerLimit !== undefined &&
          expressionNeedsSourcePreservation(expression.lowerLimit)) ||
        (expression.upperLimit !== undefined &&
          expressionNeedsSourcePreservation(expression.upperLimit))
      );
  }
}

function expressionIsSupported(expression: EquationExpression): boolean {
  if (hasControlProperties(expression)) return false;
  switch (expression.kind) {
    case 'fallback':
    case 'bar':
    case 'borderBox':
    case 'equationArray':
    case 'function':
    case 'limit':
    case 'accent':
    case 'groupCharacter':
    case 'phantom':
      return false;
    case 'delimiter':
    case 'matrix':
      return equationExpressionToLinearMath(expression) !== '';
    case 'text':
      return expression.format === undefined;
    case 'row':
      return expression.items.every(expressionIsSupported);
    case 'fraction':
      return (
        expression.type === undefined &&
        expressionIsSupported(expression.numerator) &&
        expressionIsSupported(expression.denominator)
      );
    case 'radical':
      return (
        expressionIsSupported(expression.radicand) &&
        (expression.degree === undefined || expressionIsSupported(expression.degree))
      );
    case 'script':
      return (
        expressionIsSupported(expression.base) &&
        (expression.subscript === undefined || expressionIsSupported(expression.subscript)) &&
        (expression.superscript === undefined || expressionIsSupported(expression.superscript))
      );
    case 'nary':
      return (
        expressionIsSupported(expression.body) &&
        (expression.lowerLimit === undefined || expressionIsSupported(expression.lowerLimit)) &&
        (expression.upperLimit === undefined || expressionIsSupported(expression.upperLimit))
      );
  }
}

/** Boundary-inclusive lookup, matching the hyperlink and field atom popovers. */
export function equationAtPosition(
  equations: readonly SurfaceEquation[],
  position: SemanticPosition
): SurfaceEquation | null {
  return (
    equations.find(
      (equation) =>
        equation.paragraphId === position.paragraphId &&
        position.offset >= equation.start &&
        position.offset <= equation.end
    ) ?? null
  );
}

export interface EquationOpsDeps {
  readonly session: TreeDocxSessionView;
  storyScope(): StoryScope;
  editingMode(): 'edit' | 'suggest' | 'view';
  writeRefusal(op: EquationTreeOp): string | null;
  /** The ops as suggesting mode writes them: attributed when an author is set. */
  trackedOps(ops: readonly EquationTreeOp[]): EquationTreeOp[];
  selection(): SemanticSelection;
  selectionMark(): { paragraphId: string; start: number; end: number } | null;
  commit(
    run: () => TreeApplyResult | boolean,
    selectionAfter?: () => SemanticSelection | null
  ): void;
}

/**
 * `replace` writes compact linear text; `replaceExpression` writes an `EquationExpression`,
 * which also covers structures that compact text cannot spell; `remove` deletes the equation.
 */
export type EquationAction = 'replace' | 'replaceExpression' | 'remove';

/** Engine-owned capability result for equation editing chrome. */
export type EquationCanResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      /**
       * `invalid`: the compact text or the expression passed to `can` or `applyEquation`
       * cannot be written.
       */
      readonly code: 'locked' | 'notFound' | 'unsupported' | 'invalid';
      /** An engine sentence; `localizeDisabledReason` from the i18n package translates it. */
      readonly reason: string;
      /**
       * With `invalid`: which check the expression or compact text failed. Compact text sets
       * it for ragged rows, the size limits, and text that XML cannot carry; its other syntax
       * errors have no rejection.
       */
      readonly rejection?: EquationExpressionRejection;
    };

/** The refusal reason of an expression that cannot be written, with its stable rejection. */
export function equationExpressionRefusal(rejection: EquationExpressionRejection): string {
  return `the equation expression cannot be written: ${rejection}`;
}

type EquationTreeOp = TreeDocOp;

/** Surface equation reads and atomic replace/remove writes. */
export interface EquationOps {
  equationsInCaretParagraph(): SurfaceEquation[];
  equationAtCaret(): SurfaceEquation | null;
  equationById(equationId: string): SurfaceEquation | null;
  /**
   * Whether equation chrome can run an action, with the engine-owned refusal reason.
   *
   * With `replace` and compact `text`, it also checks without a write that the text parses.
   * Chrome calls it after a refused `applyEquation` to say why, for example that the rows of a
   * typed matrix differ in length. With `replaceExpression`, it checks that `expression`
   * writes back, or the current expression of the equation when `expression` is omitted. A
   * refusal of the text or the expression has code `invalid`.
   */
  can(equationId: string, action: 'replace', text?: string): EquationCanResult;
  /** Whether `expression`, or the current expression when omitted, can replace the equation. */
  can(
    equationId: string,
    action: 'replaceExpression',
    expression?: EquationExpression
  ): EquationCanResult;
  /** Whether the equation can be removed. */
  can(equationId: string, action: 'remove'): EquationCanResult;
  /** Whether equation chrome can run `action`, without a check of new content. */
  can(equationId: string, action: EquationAction): EquationCanResult;
  /**
   * Replace the equation as one undo step. A string is compact linear text. An expression,
   * such as `SurfaceEquation.expression` with one cell changed, writes any structure of the
   * expression model, a matrix among them. An expression that fails a bound or does not read
   * back the same after it is written is refused before any write: the result is false, and
   * the commit listeners receive the reason from {@link equationExpressionRefusal}, which ends
   * with the `EquationExpressionRejection`. Call `can(id, 'replaceExpression', expression)`
   * first to get the rejection as a value. Compact text that does not parse is refused the
   * same way; `can(id, 'replace', text)` gives its reason.
   *
   * Concurrent edits: each write keeps the identity of the content that it does not change,
   * so in collaboration edits of different cells merge, also against a row insert or delete.
   * Some concurrent edits are lost, for example inside a row that the other participant
   * moves. The equations guide lists every limit:
   * https://docx-editor.dev/docs/2.x/guides/equations#concurrent-equation-edits.
   */
  applyEquation(equationId: string, equation: string | EquationExpression): boolean;
  removeEquation(equationId: string): boolean;
}

export interface EquationInteraction {
  destroy(): void;
}

/** Connect painted equation metadata to atomic selection and host chrome. */
export function createEquationInteraction(deps: {
  readonly pagesLayer: HTMLElement;
  readonly equationById: (equationId: string) => SurfaceEquation | null;
  readonly setSelection: (selection: SemanticSelection) => void;
  readonly onPopover?: (activation: EquationActivation) => void;
}): EquationInteraction {
  let pressed: { readonly equationId: string; readonly rect: EquationActivation['rect'] } | null =
    null;
  const targetFrom = (value: EventTarget | null): HTMLElement | null => {
    if (isUnsupportedComponentTarget(value)) return null;
    const view = deps.pagesLayer.ownerDocument.defaultView;
    if (!view || !isElementNode(value)) return null;
    const target = value.closest<HTMLElement>('[data-docx-equation]');
    return target && deps.pagesLayer.contains(target) ? target : null;
  };
  const activate = (equationId: string, rect: EquationActivation['rect']): void => {
    const equation = deps.equationById(equationId);
    if (!equation) return;
    // Pages that are not editable (viewing) still show the popover, with its actions disabled,
    // but the press does not select the equation whole, because nothing there can edit it.
    if (deps.pagesLayer.contentEditable !== 'false') {
      deps.setSelection({
        anchor: { paragraphId: equation.paragraphId, offset: equation.start },
        head: { paragraphId: equation.paragraphId, offset: equation.end },
      });
    }
    deps.onPopover?.({ equation, rect });
  };
  const onPointerDown = (event: PointerEvent): void => {
    pressed = null;
    const target = targetFrom(event.target);
    const equationId = target?.dataset.docxEquation;
    if (!target || !equationId) return;
    const rect = target.getBoundingClientRect();
    pressed = {
      equationId,
      rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom },
    };
  };
  const onClick = (event: MouseEvent): void => {
    const target = targetFrom(event.target);
    const equationId = target?.dataset.docxEquation;
    const remembered = pressed;
    pressed = null;
    if (!target || !equationId) {
      if (!remembered) return;
      event.preventDefault();
      activate(remembered.equationId, remembered.rect);
      return;
    }
    const rect = target.getBoundingClientRect();
    event.preventDefault();
    activate(equationId, {
      left: rect.left,
      top: rect.top,
      right: rect.right,
      bottom: rect.bottom,
    });
  };
  deps.pagesLayer.addEventListener('pointerdown', onPointerDown, true);
  deps.pagesLayer.addEventListener('click', onClick);
  return {
    destroy: () => {
      deps.pagesLayer.removeEventListener('pointerdown', onPointerDown, true);
      deps.pagesLayer.removeEventListener('click', onClick);
    },
  };
}

export function createEquationOps(deps: EquationOpsDeps): EquationOps {
  const activePart = (): OoxmlPart | null => deps.session.partFor(deps.storyScope());
  const equationsIn = (paragraphId: string): readonly SurfaceEquation[] => {
    const part = activePart();
    return part ? equationsInParagraph(part, paragraphId) : [];
  };
  const atCaret = (): SurfaceEquation | null => {
    const head = deps.selection().head;
    return equationAtPosition(equationsIn(head.paragraphId), head);
  };
  const byId = (equationId: string): SurfaceEquation | null => {
    const near = equationsIn(deps.selection().head.paragraphId).find(
      (equation) => equation.id === equationId
    );
    if (near) return near;
    for (const part of deps.session.storyParts()) {
      const node = findNode(part, equationId);
      if (
        !node ||
        node.kind !== 'generic' ||
        node.namespaceUri !== OFFICE_MATH_NAMESPACE_URI ||
        node.localName !== 'oMath'
      ) {
        continue;
      }
      let ancestor: OoxmlNode | null = node;
      while (ancestor && ancestor.kind !== 'paragraph') {
        ancestor = parentOf(part, ancestor.id);
      }
      if (!ancestor || ancestor.kind !== 'paragraph') return null;
      return (
        equationsInParagraph(part, ancestor.id).find((equation) => equation.id === equationId) ??
        null
      );
    }
    return null;
  };
  /** In suggesting mode a removal is a tracked deletion of the equation's one offset. */
  const removalOps = (equation: SurfaceEquation): EquationTreeOp[] =>
    deps.editingMode() === 'suggest'
      ? deps.trackedOps([
          {
            op: 'deleteText',
            paragraphId: equation.paragraphId,
            start: equation.start,
            end: equation.end,
          },
        ])
      : [{ op: 'removeMathEquation', equationId: equation.id }];
  const transact = (equation: SurfaceEquation, ops: readonly EquationTreeOp[]): boolean => {
    let committed = false;
    const after = { paragraphId: equation.paragraphId, offset: equation.start };
    deps.commit(
      () => {
        const result = deps.session.applyTreeOps(
          [...ops],
          deps.selectionMark(),
          { paragraphId: after.paragraphId, start: after.offset, end: after.offset },
          deps.storyScope()
        );
        committed = result.committed;
        return result;
      },
      () => ({ anchor: after, head: after })
    );
    return committed;
  };
  type Refusal = Exclude<EquationCanResult, { readonly ok: true }>;
  /** The source `m:oMath` of `equation` in the story parts, or null. */
  const sourceNode = (equation: SurfaceEquation): OoxmlNode | null =>
    deps.session
      .storyParts()
      .map((part) => findNode(part, equation.id))
      .find((found) => found !== null && found !== undefined) ?? null;
  /** The checked frozen copy of `expression`, which the write then sends, or the refusal. */
  const checkExpression = (
    equation: SurfaceEquation,
    expression: EquationExpression
  ): { readonly ok: true; readonly expression: EquationExpression } | Refusal => {
    const node = sourceNode(equation);
    let next = 0;
    // A dry run with throwaway ids: the store writes the same input again at apply.
    const checked = equationExpressionReplacementOmml(expression, () => `check-${++next}`, node);
    return checked.ok
      ? { ok: true, expression: checked.expression }
      : {
          ok: false,
          code: 'invalid',
          reason: equationExpressionRefusal(checked.reason),
          rejection: checked.reason,
        };
  };
  /** Every check except the write-back of an expression. */
  const baseCapability = (equation: SurfaceEquation, action: EquationAction): EquationCanResult => {
    const equationId = equation.id;
    // A tracked deletion strikes an equation whole; a REPLACEMENT has no tracked form yet, so
    // it is refused before `applyTreeOps` rather than made permanent and unreviewable. One
    // display holds every equation in it at ONE offset, so striking one would strike them all.
    if (deps.editingMode() === 'suggest') {
      if (action !== 'remove') {
        return { ok: false, code: 'unsupported', reason: SUGGESTING_EQUATION_REFUSAL };
      }
      const shared = equationsIn(equation.paragraphId).filter((e) => e.start === equation.start);
      if (shared.length > 1) {
        return { ok: false, code: 'unsupported', reason: SUGGESTING_DISPLAY_REFUSAL };
      }
    }
    if (action === 'replace' && sourcePreservingEquations.has(equation)) {
      return {
        ok: false,
        code: 'unsupported',
        reason: compactStructureRefusal(equation.expression) ?? SOURCE_FORMAT_EQUATION_REFUSAL,
      };
    }
    if (
      action === 'replace' &&
      equation.supported &&
      equation.linear === '' &&
      equation.fallbackText !== ''
    ) {
      // A form that only the size limits stop, such as a 16 by 16 matrix, says so first.
      const tooLarge = equationLinearMathLimit(equation.expression) !== null;
      return {
        ok: false,
        code: 'unsupported',
        reason: tooLarge
          ? COMPACT_FORM_TOO_LARGE_REFUSAL
          : (compactStructureRefusal(equation.expression) ?? NO_LINEAR_FORM_EQUATION_REFUSAL),
      };
    }
    const [op] =
      action === 'replace'
        ? [{ op: 'setMathEquation', equationId, linear: equation.linear } as const]
        : action === 'replaceExpression'
          ? // The new expression is not known yet, and the current one need not write back
            // (run `format`, for example), so the probe asks only whether the atom may change.
            // Outside suggesting mode a removal addresses the same atom under the same locks.
            [{ op: 'removeMathEquation', equationId } as const]
          : removalOps(equation);
    const reason = op ? deps.writeRefusal(op) : null;
    return reason === null ? { ok: true } : { ok: false, code: 'locked', reason };
  };
  /**
   * Whether typed compact text parses and its OMML stays within the equation limits; an
   * unchanged linear form always does. A dry run with throwaway ids: the store writes the same
   * text again at apply, with the formatting of the replaced equation.
   */
  const checkText = (equation: SurfaceEquation, input: string): EquationCanResult => {
    if (equation.supported && equation.linear === input) return { ok: true };
    let next = 0;
    const parsed = linearMathReplacementOmml(input, () => `check-${++next}`, sourceNode(equation));
    if (parsed.ok) return { ok: true };
    const rejection = parsed.reason;
    // Ragged rows and the size limits get their own reasons, which say what to change.
    switch (rejection) {
      case 'ragged-matrix':
        return { ok: false, code: 'invalid', reason: MATRIX_RAGGED_REFUSAL, rejection };
      case 'matrix-size':
        return { ok: false, code: 'invalid', reason: MATRIX_SIZE_REFUSAL, rejection };
      case 'text-limit':
        return { ok: false, code: 'invalid', reason: COMPACT_TEXT_REFUSAL, rejection };
      case 'depth-limit':
      case 'node-limit':
        return { ok: false, code: 'invalid', reason: COMPACT_SIZE_REFUSAL, rejection };
      case 'invalid-xml-text':
        return { ok: false, code: 'invalid', reason: COMPACT_SYNTAX_REFUSAL, rejection };
      default:
        return { ok: false, code: 'invalid', reason: COMPACT_SYNTAX_REFUSAL };
    }
  };
  const capability = (
    equationId: string,
    action: EquationAction,
    input?: string | EquationExpression
  ): EquationCanResult => {
    const equation = byId(equationId);
    if (!equation) return { ok: false, code: 'notFound', reason: 'no equation with that id' };
    const base = baseCapability(equation, action);
    if (!base.ok) return base;
    if (action === 'replace') {
      return typeof input === 'string' ? checkText(equation, input) : base;
    }
    if (action !== 'replaceExpression') return base;
    // Without an expression, the question is whether the current one writes back. A string
    // is not an expression, and the check refuses it as `invalid-expression`.
    const checked = checkExpression(equation, (input ?? equation.expression) as EquationExpression);
    return checked.ok ? { ok: true } : checked;
  };
  const refuse = (result: Exclude<EquationCanResult, { readonly ok: true }>): false => {
    deps.commit(() => ({
      committed: false,
      rejected: true,
      opCount: 0,
      reason: result.reason,
      ...(result.rejection === undefined ? {} : { detail: result.rejection }),
    }));
    return false;
  };

  return {
    equationsInCaretParagraph: () => [...equationsIn(deps.selection().head.paragraphId)],
    equationAtCaret: atCaret,
    equationById: byId,
    can: capability,
    applyEquation(equationId, input) {
      const equation = byId(equationId);
      if (!equation) return false;
      if (typeof input !== 'string') {
        const allowed = baseCapability(equation, 'replaceExpression');
        if (!allowed.ok) return refuse(allowed);
        const checked = checkExpression(equation, input);
        if (!checked.ok) return refuse(checked);
        // An unchanged expression writes nothing and adds no undo step, as unchanged text does.
        if (sameEquationExpression(checked.expression, equation.expression)) return true;
        // The op carries the copy that was checked, so a later change to `input` cannot reach it.
        const expression = checked.expression;
        return transact(equation, [{ op: 'setMathEquation', equationId, expression }]);
      }
      const allowed = capability(equationId, 'replace', input);
      if (!allowed.ok) return refuse(allowed);
      if (equation.supported && equation.linear === input) return true;
      return transact(equation, [{ op: 'setMathEquation', equationId, linear: input }]);
    },
    removeEquation(equationId) {
      const equation = byId(equationId);
      if (!equation) return false;
      const allowed = capability(equationId, 'remove');
      if (!allowed.ok) return refuse(allowed);
      return transact(equation, removalOps(equation));
    },
  };
}
