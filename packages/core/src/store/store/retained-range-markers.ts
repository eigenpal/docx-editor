// The range markers that outlive content an edit removes.
//
// A bookmark, a comment range, a permission range, a move range and a custom XML revision range
// are "cross structure" annotations: a start element and an end element that pair by their
// `w:id` and hold no content (ECMA-376 Part 1, 17.13.2). The pairs:
// - `w:bookmarkStart` (CT_Bookmark) and `w:bookmarkEnd` (CT_MarkupRange): Part 1, 17.13.6.2
//   and 17.13.6.1.
// - `w:commentRangeStart` and `w:commentRangeEnd` (CT_MarkupRange): Part 1, 17.13.4.4 and
//   17.13.4.3. The comment's `w:commentReference` run (CT_Markup) anchors it: Part 1, 17.13.4.5.
// - `w:permStart` (CT_PermStart) and `w:permEnd` (CT_Perm): Part 1, 17.13.7.2 and 17.13.7.1.
// - `w:moveFromRangeStart` and `w:moveToRangeStart` (CT_MoveBookmark) and their ends: Part 1,
//   17.13.5.24 and 17.13.5.28.
// - `w:customXmlInsRangeStart` and the other custom XML revision ranges: Part 1, 17.13.5.7,
//   17.13.5.5, 17.13.5.9, and 17.13.5.11, with their ends.
//
// When an edit removes a container (a content control, a hyperlink, a tracked change), a
// marker inside it whose partner sits outside must stay, or the partner is left without one.
// A pair that starts and ends inside the removed container goes with it, as the range it
// marked is gone.

import { parentNodeOf } from '../package/ooxml-edit.ts';
import { isContentRevisionKind, WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { isInlineControl, runContentOf } from './content-control-checkbox.ts';

const MAX_DEPTH = 32;

/** Range start element → the family its id is unique in. */
const STARTS: ReadonlyMap<string, string> = new Map([
  ['bookmarkStart', 'bookmark'],
  ['commentRangeStart', 'comment'],
  ['permStart', 'perm'],
  ['moveFromRangeStart', 'moveFrom'],
  ['moveToRangeStart', 'moveTo'],
  ['customXmlInsRangeStart', 'customXmlIns'],
  ['customXmlDelRangeStart', 'customXmlDel'],
  ['customXmlMoveFromRangeStart', 'customXmlMoveFrom'],
  ['customXmlMoveToRangeStart', 'customXmlMoveTo'],
]);

/** Range end element → its family. */
const ENDS: ReadonlyMap<string, string> = new Map([
  ['bookmarkEnd', 'bookmark'],
  ['commentRangeEnd', 'comment'],
  ['permEnd', 'perm'],
  ['moveFromRangeEnd', 'moveFrom'],
  ['moveToRangeEnd', 'moveTo'],
  ['customXmlInsRangeEnd', 'customXmlIns'],
  ['customXmlDelRangeEnd', 'customXmlDel'],
  ['customXmlMoveFromRangeEnd', 'customXmlMoveFrom'],
  ['customXmlMoveToRangeEnd', 'customXmlMoveTo'],
]);

function isWmlElement(node: OoxmlNode): node is OoxmlElement {
  return node.kind !== 'textValue' && node.namespaceUri === WML_NAMESPACE_URI;
}

function idOf(node: OoxmlElement): string {
  return node.attributes.find((attribute) => attribute.localName === 'id')?.value ?? '';
}

/** A run that only anchors a comment: one `w:commentReference` and nothing else. */
export function isCommentAnchorRun(node: OoxmlNode): boolean {
  if (node.kind !== 'run') return false;
  const content = runContentOf(node);
  return (
    content.length === 1 && isWmlElement(content[0]!) && content[0].localName === 'commentReference'
  );
}

/** The family and id a marker or a comment anchor belongs to, and which end it is. */
export function markerKey(
  node: OoxmlNode
): { key: string; end: 'start' | 'end' | 'anchor' } | null {
  if (isCommentAnchorRun(node)) {
    const reference = runContentOf(node as OoxmlElement)[0] as OoxmlElement;
    return { key: `comment:${idOf(reference)}`, end: 'anchor' };
  }
  if (!isWmlElement(node)) return null;
  const start = STARTS.get(node.localName);
  if (start) return { key: `${start}:${idOf(node)}`, end: 'start' };
  const end = ENDS.get(node.localName);
  if (end) return { key: `${end}:${idOf(node)}`, end: 'end' };
  return null;
}

/** Whether a node marks one end of a range, such as a bookmark or a comment range. */
export function isRangeMarker(node: OoxmlNode): boolean {
  return isWmlElement(node) && (STARTS.has(node.localName) || ENDS.has(node.localName));
}

export interface RetainOptions {
  /** Node ids to drop even when their partner stays, such as spent move-range markers. */
  readonly drop?: ReadonlySet<string>;
  /**
   * A control to keep as a shell around the markers it holds, such as one locked against
   * removal. Without it every control inside the removed content goes.
   */
  readonly keepShell?: (control: OoxmlElement) => boolean;
}

/**
 * What stays of `removed` once an edit removes it: each range marker whose partner is not
 * inside it, each comment anchor run whose comment range is not inside it, and each control
 * `keepShell` names, emptied but for the markers it holds. In document order, with node ids
 * unchanged.
 */
export function retainedRangeMarkers(removed: OoxmlNode, options: RetainOptions = {}): OoxmlNode[] {
  const starts = new Set<string>();
  const ends = new Set<string>();
  const count = (node: OoxmlNode, depth: number): void => {
    if (node.kind === 'textValue' || depth > MAX_DEPTH) return;
    const marker = markerKey(node);
    if (marker) {
      if (marker.end === 'start') starts.add(marker.key);
      else if (marker.end === 'end') ends.add(marker.key);
      return;
    }
    for (const child of node.children) count(child, depth + 1);
  };
  count(removed, 0);
  /** A pair that starts and ends inside the removed content goes with it. */
  const enclosed = (key: string): boolean => starts.has(key) && ends.has(key);

  const build = (node: OoxmlNode, depth: number): OoxmlNode[] => {
    if (node.kind === 'textValue' || depth > MAX_DEPTH) return [];
    if (options.drop?.has(node.id)) return [];
    const marker = markerKey(node);
    if (marker) {
      return enclosed(marker.key) ? [] : [node];
    }
    if (node.kind === 'contentControl' && options.keepShell?.(node)) {
      return [
        {
          ...node,
          children: node.children.map((child) =>
            child.kind === 'contentControlContent'
              ? { ...child, children: child.children.flatMap((c) => build(c, depth + 2)) }
              : child
          ),
        } as OoxmlNode,
      ];
    }
    return node.children.flatMap((child) => build(child, depth + 1));
  };
  return build(removed, 0);
}

/**
 * What a control removal leaves in the control's place: its content when the removal keeps
 * it, else each range marker in it whose partner is outside the control. A bookmark that ends
 * after the control keeps its start.
 */
export function removedControlLeftovers(
  content: OoxmlElement | undefined,
  keepContent: boolean
): OoxmlNode[] {
  if (!content) return [];
  return keepContent ? [...content.children] : retainedRangeMarkers(content);
}

/**
 * The tracked change a control removal empties, and the element that holds it.
 *
 * `w:ins`, `w:del`, `w:moveFrom`, and `w:moveTo` (CT_RunTrackChange, ECMA-376 Part 1, 17.13.5.18,
 * 17.13.5.14, 17.13.5.22, and 17.13.5.25) mark the content inside them. When the removal leaves
 * `owner` with only the markers it keeps (`alone`), the wrapper marks nothing and goes. A wrapper
 * that holds only that wrapper, such as a `w:ins` around a `w:del`, goes with it. Null when the
 * owner is not a tracked change, holds other content, or has no parent.
 */
export function emptiedRevisionWrapper(
  part: OoxmlPart,
  owner: OoxmlElement,
  alone: boolean
): { readonly wrapper: OoxmlElement; readonly outer: OoxmlElement } | null {
  if (!alone || !isContentRevisionKind(owner.kind)) return null;
  let wrapper = owner;
  let outer = parentNodeOf(part, owner.id);
  for (let depth = 0; outer && depth < MAX_DEPTH; depth += 1) {
    const only = outer.children.length === 1 && outer.children[0]!.id === wrapper.id;
    if (!only || !isContentRevisionKind(outer.kind)) break;
    wrapper = outer;
    outer = parentNodeOf(part, outer.id);
  }
  return outer ? { wrapper, outer } : null;
}

function isParagraph(node: OoxmlNode | undefined): node is OoxmlElement {
  return node !== undefined && node.kind === 'paragraph';
}

/** `paragraph` with `nodes` after its properties, or at its end. */
function paragraphWith(paragraph: OoxmlElement, nodes: readonly OoxmlNode[], atEnd: boolean) {
  const properties = (node: OoxmlNode) => isWmlElement(node) && node.localName === 'pPr';
  const head = atEnd ? paragraph.children : paragraph.children.filter(properties);
  const tail = atEnd ? [] : paragraph.children.filter((node) => !properties(node));
  return { ...paragraph, children: [...head, ...nodes, ...tail] } as OoxmlNode;
}

/**
 * The owner's children once the control `controlId` goes, and the paragraphs that changed
 * beside it. What stands in the control's place: its content when `keepContent`, else the
 * paragraph `filler` holding the markers kept, else the markers kept. A control in run content
 * leaves its markers where it stood. A block control's markers move into the paragraphs beside
 * it, so they stay in run content where readers look for them: range starts to the start of
 * the next paragraph, range ends and comment anchor runs to the end of the previous one, each
 * to the other side when one is missing. With no paragraph on either side, a range marker
 * stays at block level, where `EG_RangeMarkupElements` admits it (ECMA-376 Part 1, 17.13.2),
 * and a comment anchor run, which needs a paragraph, goes.
 */
export function childrenAfterControl(
  part: OoxmlPart,
  owner: OoxmlElement,
  controlId: string,
  kept: readonly OoxmlNode[],
  keepContent: boolean,
  filler: OoxmlElement | null
): { children: OoxmlNode[]; touched: string[] } {
  const at = owner.children.findIndex((child) => child.id === controlId);
  const before = owner.children.slice(0, Math.max(0, at - 1));
  const after = owner.children.slice(at + 2);
  let previous = owner.children[at - 1];
  let next = owner.children[at + 1];
  const touched: string[] = [];
  let stay: readonly OoxmlNode[] = kept;
  if (filler) stay = [{ ...filler, children: [...filler.children, ...kept] } as OoxmlNode];
  else if (!keepContent && kept.length > 0 && !isInlineControl(part, controlId)) {
    const starts = kept.filter((node) => markerKey(node)?.end === 'start');
    const rest = kept.filter((node) => markerKey(node)?.end !== 'start');
    const both = isParagraph(previous) && isParagraph(next);
    if (isParagraph(next) && (both ? starts : kept).length > 0) {
      next = paragraphWith(next, both ? starts : kept, false);
      touched.push(next.id);
    }
    if (isParagraph(previous) && (both ? rest : isParagraph(next) ? [] : kept).length > 0) {
      previous = paragraphWith(previous, both ? rest : kept, true);
      touched.push(previous.id);
    }
    stay =
      isParagraph(previous) || isParagraph(next)
        ? []
        : kept.filter((node) => markerKey(node)?.end !== 'anchor');
  }
  const around = (node: OoxmlNode | undefined) => (node === undefined ? [] : [node]);
  const middle = at < 0 ? [] : [...around(at > 0 ? previous : undefined), ...stay, ...around(next)];
  return { children: at < 0 ? [...owner.children] : [...before, ...middle, ...after], touched };
}
