import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import { wmlAttribute } from './revision-address.ts';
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
 * The start or end marker of a range: a bookmark (`w:bookmarkStart`, ECMA-376 Part 1,
 * 17.13.6.2; `w:bookmarkEnd`, 17.13.6.1), a comment range (`w:commentRangeStart`, 17.13.4.4),
 * a range permission (`w:permStart`, 17.13.7.2), a move range (`w:moveFromRangeStart`,
 * 17.13.5.24, and its siblings), or a custom XML revision range.
 */
const RANGE_MARKER = /^(bookmark|perm|[A-Za-z]+Range)(Start|End)$/;

/** Whether the node is a WordprocessingML range start or end marker. */
export function isRangeMarker(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    node.namespaceUri === WML_NAMESPACE_URI &&
    RANGE_MARKER.test(node.localName)
  );
}

/** Whether the node is a WordprocessingML range end marker. */
export function isRangeEnd(node: OoxmlNode): boolean {
  return isRangeMarker(node) && node.kind !== 'textValue' && node.localName.endsWith('End');
}

/**
 * Whether the control holds one end of a range whose other end lies outside it. A whole strike
 * puts the control inside one `w:del` (CT_RunTrackChange, ECMA-376 Part 1, 17.13.5.14), so
 * Accept would remove one end and leave the other. A `w:bookmarkStart` without its
 * `w:bookmarkEnd` is not conformant (17.13.6.2).
 */
export function holdsOpenRange(control: OoxmlNode): boolean {
  const open = new Map<string, number>();
  const visit = (node: OoxmlNode): void => {
    if (node.kind === 'textValue') return;
    const marker = node.namespaceUri === WML_NAMESPACE_URI && RANGE_MARKER.exec(node.localName);
    if (marker) {
      const key = `${marker[1]}:${wmlAttribute(node, 'id') ?? ''}`;
      open.set(key, (open.get(key) ?? 0) + (marker[2] === 'End' ? -1 : 1));
    }
    for (const child of node.children) visit(child);
  };
  visit(control);
  for (const count of open.values()) if (count !== 0) return true;
  return false;
}

/**
 * Whether Accept of a strike from inside could drop part of what the control holds: another
 * control sits inside it, or a range marker sits inside a link or other inline wrapper rather
 * than directly in `w:sdtContent`. Accept empties the control and restores its prompt, and
 * that keeps only the markers directly in `w:sdtContent`.
 */
function nestsPartsInside(control: OoxmlNode): boolean {
  const visit = (node: OoxmlNode, wrapped: boolean): boolean =>
    node.kind !== 'textValue' &&
    node.children.some(
      (child) =>
        child.kind === 'contentControl' ||
        (wrapped && isRangeMarker(child)) ||
        visit(child, wrapped || (node.kind === 'contentControlContent' && child.kind !== 'run'))
    );
  return visit(control, false);
}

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
 * An unlocked control that {@link holdsOpenRange}, shows its own content, and nests nothing
 * that Accept would drop (see `nestsPartsInside`) is not struck whole: Accept would split the
 * range. It is struck from inside, as a range inside one boundary is, so Accept keeps the
 * control and both ends, as it keeps the markers of struck text outside a control. Any other
 * control that holds an open range stays a whole strike here, and the tracked-delete applier
 * refuses it (`tracked-control-open-range`): a `contentLocked`, prompt-showing, or data-bound
 * (`w:dataBinding`) control has no strike from inside that a reviewer could accept, and Accept
 * empties a control and restores its prompt, which drops a nested control or a link with what
 * it holds.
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
  control: OoxmlNode
): boolean {
  if (
    span === null ||
    span.start >= span.end ||
    range.start > span.start ||
    span.end > range.end ||
    lockForbidsRemoval(lock)
  )
    return false;
  const properties = contentControlPropertiesOf(control);
  if (lockForbidsEdit(lock) || properties.showingPlaceholder) return true;
  return (
    lock === 'unlocked' &&
    (range.start < span.start || range.continuesBefore === true) &&
    (span.end < range.end || range.continuesAfter === true) &&
    (properties.dataBinding !== undefined || !holdsOpenRange(control) || nestsPartsInside(control))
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
export function holdsRevision(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    node.children.some(
      (child) =>
        child.kind !== 'textValue' && (child.kind.startsWith('revision') || holdsRevision(child))
    )
  );
}

/** Whether an equation sits anywhere inside the node; its runs have no deleted form here. */
export function holdsMath(node: OoxmlNode): boolean {
  return (
    node.kind !== 'textValue' &&
    node.children.some(
      (child) => child.kind !== 'textValue' && (isOmmlEquationAtom(child) || holdsMath(child))
    )
  );
}
