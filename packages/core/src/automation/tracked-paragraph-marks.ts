// Which paragraph marks a tracked deletion may strike, and which paragraph follows one.
//
// Accepting a struck mark joins the paragraph to the next one. Some content cannot survive
// that join, so a tracked deletion refuses to strike those marks rather than propose a
// change whose acceptance damages the document.
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { findNode, parentNodeOf } from '../store/package/ooxml-edit.ts';
import { fldCharType } from '../store/package/field-nodes.ts';
import { isDrawingKnownKind } from '../store/package/ooxml-drawing-rules.ts';
import { nextInlineContainerDepth, WML_NAMESPACE_URI } from '../store/package/ooxml-shared.ts';
import {
  declaredLockOf,
  namedChild,
  paragraphPropertiesNodeOf,
} from '../store/store/tree-op-nodes.ts';
import { isInertMarker } from '../store/store/revision-marker-content.ts';
import { wmlAttribute } from '../store/store/revision-address.ts';
import { paragraphMarkRevisionOf } from '../store/store/tree-op-tracked-marks.ts';
import {
  hasNoDeletedForm,
  strikesWholeControl,
  wholeStrikeExceedsDepth,
} from '../store/store/tree-op-control-strike.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';
import {
  contentControlPropertiesOf,
  resolveContentControlLock,
} from '../store/package/content-control-nodes.ts';
import type { AutomationError } from './protocol.ts';

const MAX_CHECK_DEPTH = 64;

/**
 * A child's index in its parent. Nodes are immutable, so one map per parent serves every
 * paragraph a batch plans against the same tree, instead of a scan per paragraph.
 */
const positions = new WeakMap<OoxmlNode, ReadonlyMap<string, number>>();
function positionIn(parent: OoxmlNode, childId: string): number {
  if (parent.kind === 'textValue') return -1;
  let map = positions.get(parent);
  if (!map) {
    const built = new Map<string, number>();
    parent.children.forEach((child, index) => {
      if (!built.has(child.id)) built.set(child.id, index);
    });
    map = built;
    positions.set(parent, map);
  }
  return map.get(childId) ?? -1;
}

/** Containers whose content is a separate story, not part of the paragraph's text. */
const OWN_STORIES = new Set(['drawing', 'pict', 'object', 'AlternateContent', 'txbxContent']);

/** `detail` is a reason token or public code, so the refusal names a stable `edit.*` code. */
const refusal = (message: string, detail: string): AutomationError => ({
  code: 'unsupported-capability',
  message,
  detail,
});

/** The part of a paragraph that a tracked deletion strikes, as the store's `deleteText` takes it. */
export interface StruckPiece {
  readonly start: number;
  readonly end: number;
  /** The deletion goes on across the paragraph mark before `start`. */
  readonly continuesBefore?: boolean;
  /** The deletion goes on across this paragraph's mark after `end`. */
  readonly continuesAfter?: boolean;
}

/**
 * The start or end marker of a range: a bookmark (`w:bookmarkStart`, ECMA-376 Part 1,
 * 17.13.6.2), a comment range (`w:commentRangeStart`, 17.13.4.4), a range permission
 * (`w:permStart`, 17.13.7.2), a move range, or a custom XML revision range
 * (`w:customXmlInsRangeStart`, 17.13.5.7, and its deletion and move siblings).
 */
const RANGE_MARKER = /^(bookmark|perm|[A-Za-z]+Range)(Start|End)$/;

/**
 * Whether the control holds one end of a range whose other end lies outside it. Accept
 * removes the control whole, so it would take one end and leave the other.
 */
function holdsOpenRange(control: OoxmlNode): boolean {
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
 * Why a tracked deletion may not strike this paragraph's mark, or null.
 *
 * - A mark with `w:sectPr` ends a section. Joining it would merge two sections.
 * - An inline content control (`w:sdt`, CT_SdtRun, ECMA-376 Part 1, 17.5.2.31) that `piece`
 *   does not strike whole would survive the join as an empty control shell: Accept combines
 *   what the paragraph keeps with the next paragraph (ECMA-376 Part 1, 17.13.5.15). A control
 *   that `piece` strikes whole goes inside one `w:del` (ECMA-376 Part 1, 17.13.5.14), so
 *   Accept removes it. A control locked against removal refuses at any depth, and so does a
 *   control that holds one end of a range, or whose text a whole strike would nest too deeply.
 *   Controls inside a drawing or text box belong to that story and do not count.
 * - A complex field that starts or ends in this paragraph and closes in another would take
 *   the next paragraph's text as its result.
 */
export function markStrikeRefusal(
  part: OoxmlPart,
  paragraphId: string,
  piece: StruckPiece
): AutomationError | null {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return null;
  if (namedChild(paragraphPropertiesNodeOf(paragraph), 'sectPr'))
    return refusal('a tracked deletion cannot remove a section break', 'carries-section-mark');
  // Outermost controls only: a control inside a control struck whole goes with it.
  const controls: OoxmlNode[] = [];
  let strikeTooDeep = false;
  // Accept keeps a control whose own lock forbids its removal, at any depth, as an emptied
  // shell (`lockedControlShells`). A whole strike of its outer control cannot remove it.
  let removalLocked = false;
  let fieldDepth = 0;
  let unbalanced = false;
  let tooDeep = false;
  const visit = (
    node: OoxmlNode,
    depth: number,
    inControl: boolean,
    containerDepth: number
  ): void => {
    if (node.kind === 'textValue' || tooDeep) return;
    // Past the cap nothing below is checked, so the paragraph cannot be proven safe.
    if (depth > MAX_CHECK_DEPTH) {
      tooDeep = true;
      return;
    }
    // A drawing or text box holds its own story; its controls and fields stay inside it.
    if (isDrawingKnownKind(node.kind) || OWN_STORIES.has(node.localName)) return;
    const control = node.kind === 'contentControl';
    if (control && !inControl) {
      controls.push(node);
      if (wholeStrikeExceedsDepth(node, containerDepth)) strikeTooDeep = true;
    }
    if (control && declaredLockOf(node).wrapper) removalLocked = true;
    if (node.kind === 'fldChar') {
      const type = fldCharType(node);
      if (type === 'begin') fieldDepth += 1;
      else if (type === 'end') {
        if (fieldDepth === 0) unbalanced = true;
        else fieldDepth -= 1;
      }
    }
    const next = nextInlineContainerDepth(node, containerDepth);
    for (const child of node.children) visit(child, depth + 1, inControl || control, next);
  };
  for (const child of paragraph.children) visit(child, 0, false, 0);
  if (tooDeep) return refusal('the paragraph nests content too deeply to check', 'resource-limit');
  if (controls.length > 0) {
    const offsets = paragraphOffsetIndex(paragraph);
    // The store decides a whole strike with the control's own lock (`w:lock`, ECMA-376 Part 1,
    // 17.5.2.23). `sdtLocked` and `sdtContentLocked` forbid the removal, so a control with
    // either lock refuses here, also inside another control. So does a control with no deleted
    // form, which the store refuses to strike, and a control that holds one end of a range,
    // which Accept would split.
    const shell =
      removalLocked ||
      controls.some(
        (control) =>
          hasNoDeletedForm(control) ||
          holdsOpenRange(control) ||
          !strikesWholeControl(
            offsets.spanOf(control),
            piece,
            resolveContentControlLock([contentControlPropertiesOf(control).lock]),
            control
          )
      );
    if (shell)
      return refusal(
        'a tracked paragraph deletion cannot remove an inline content control',
        'edit.tracked-structure-unsupported'
      );
    // The store refuses a whole strike that nests the control's text past the inline bound.
    if (strikeTooDeep)
      return refusal(
        'the paragraph nests content too deeply to strike its controls',
        'resource-limit'
      );
  }
  if (unbalanced || fieldDepth > 0)
    return refusal('a field crosses this paragraph mark', 'field-structure');
  return null;
}

/**
 * The paragraph that directly follows this one in its container, skipping position markers
 * such as bookmark ends between paragraphs. Null when something else follows, or nothing.
 */
export function nextSiblingParagraph(part: OoxmlPart, paragraphId: string): OoxmlNode | null {
  const parent = parentNodeOf(part, paragraphId);
  if (!parent) return null;
  const at = positionIn(parent, paragraphId);
  if (at < 0) return null;
  for (let index = at + 1; index < parent.children.length; index += 1) {
    const sibling = parent.children[index]!;
    if (sibling.kind === 'paragraph') return sibling;
    if (!isInertMarker(sibling)) return null;
  }
  return null;
}

/**
 * Whether these paragraphs follow one another in one container, with only position markers
 * between them. One pass over the container, so a range over many paragraphs stays linear.
 */
export function areSiblingParagraphs(part: OoxmlPart, ids: readonly string[]): boolean {
  if (ids.length < 2) return true;
  const parent = parentNodeOf(part, ids[0]!);
  if (!parent) return false;
  const children = parent.children;
  let at = positionIn(parent, ids[0]!);
  if (at < 0) return false;
  for (let index = 1; index < ids.length; index += 1) {
    let next = at + 1;
    while (
      next < children.length &&
      children[next]!.kind !== 'paragraph' &&
      isInertMarker(children[next]!)
    )
      next += 1;
    if (children[next]?.id !== ids[index]) return false;
    at = next;
  }
  return true;
}

/**
 * Whether the paragraph before this one ends with the author's own pending mark deletion.
 *
 * A deletion that starts this paragraph would continue that one and review as one decision
 * with it, so it refuses, as a deletion beside the author's deletion inside a paragraph does.
 */
export function followsOwnMarkDeletion(
  part: OoxmlPart,
  paragraphId: string,
  author: string
): boolean {
  const parent = parentNodeOf(part, paragraphId);
  if (!parent) return false;
  const at = positionIn(parent, paragraphId);
  for (let index = at - 1; index >= 0; index -= 1) {
    const sibling = parent.children[index]!;
    if (sibling.kind === 'paragraph')
      return paragraphMarkRevisionOf(sibling, 'del')?.author === author;
    if (!isInertMarker(sibling)) return false;
  }
  return false;
}
