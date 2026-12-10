import {
  contentControlPropertiesOf,
  lockForbidsEdit,
  lockForbidsRemoval,
  type ContentControlLock,
} from '../package/content-control-nodes.ts';
import type { OoxmlNode } from '../package/ooxml-tree.ts';
import { MAX_INLINE_CONTAINER_DEPTH, nextInlineContainerDepth } from '../package/ooxml-shared.ts';
import { isOmmlEquationAtom } from '../package/omml-display.ts';
import type { OffsetSpan } from './tree-op-segments.ts';

/**
 * Whether a tracked deletion over `range` strikes this control WHOLE: the range covers all of
 * it, its lock allows removing it, and one of these holds:
 *
 * - the lock forbids editing what it holds (`contentLocked`);
 * - it shows its prompt (`w:showingPlcHdr`). A prompt is what an empty control shows, so
 *   striking it from inside proposed nothing a reviewer could accept;
 * - it is unlocked and the range reaches past both of its boundaries: past its content on each
 *   side, or across a paragraph mark there (`continuesBefore`, `continuesAfter`). An untracked
 *   deletion of the same range removes the control (`w:sdt`, CT_SdtRun, ECMA-376 §17.5.2.31),
 *   so accepting this one does too. A range inside one boundary strikes only the content.
 *
 * The tracked-delete applier writes such a control inside one `w:del`; every other control is
 * struck from inside, as before.
 */
export function strikesWholeControl(
  span: OffsetSpan | null,
  range: {
    readonly start: number;
    readonly end: number;
    readonly continuesBefore?: boolean;
    readonly continuesAfter?: boolean;
  },
  lock: ContentControlLock,
  control?: OoxmlNode
): boolean {
  return (
    span !== null &&
    span.start < span.end &&
    range.start <= span.start &&
    span.end <= range.end &&
    (lockForbidsEdit(lock) ||
      (control !== undefined && contentControlPropertiesOf(control).showingPlaceholder) ||
      (lock === 'unlocked' &&
        (range.start < span.start || range.continuesBefore === true) &&
        (span.end < range.end || range.continuesAfter === true))) &&
    !lockForbidsRemoval(lock)
  );
}

/**
 * Whether a control struck whole has no deleted form, so the store refuses to strike it: a
 * revision wrapper sits inside it (a `w:del` cannot hold a `w:ins`), or an equation does (its
 * runs have no deleted form).
 */
export function hasNoDeletedForm(control: OoxmlNode): boolean {
  return holdsRevision(control) || holdsMath(control);
}

/**
 * Whether striking this control whole, at inline container depth `depth`, puts its runs past
 * `MAX_INLINE_CONTAINER_DEPTH`. The `w:del` around it adds one container level, and the
 * paragraph's offsets do not reach content past the bound, so that text would drop out of
 * reads and layout.
 */
export function wholeStrikeExceedsDepth(control: OoxmlNode, depth: number): boolean {
  return deepestRunDepth(control, depth + 1) >= MAX_INLINE_CONTAINER_DEPTH;
}

/** The deepest inline container depth of a run in the node, capped at the bound. */
function deepestRunDepth(node: OoxmlNode, depth: number): number {
  if (node.kind === 'textValue' || node.kind === 'run' || depth >= MAX_INLINE_CONTAINER_DEPTH)
    return depth;
  const next = nextInlineContainerDepth(node, depth);
  let deepest = depth;
  for (const child of node.children) {
    deepest = Math.max(deepest, deepestRunDepth(child, next));
    if (deepest >= MAX_INLINE_CONTAINER_DEPTH) break;
  }
  return deepest;
}

/** Whether a revision wrapper sits anywhere inside the node. */
function holdsRevision(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    node.children.some(
      (child) =>
        child.kind !== 'textValue' && (child.kind.startsWith('revision') || holdsRevision(child))
    )
  );
}

/** Whether an equation sits anywhere inside the node; its runs have no deleted form here. */
function holdsMath(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    node.children.some(
      (child) => child.kind !== 'textValue' && (isOmmlEquationAtom(child) || holdsMath(child))
    )
  );
}
