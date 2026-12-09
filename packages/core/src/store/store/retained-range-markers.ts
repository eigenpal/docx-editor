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
//
// When an edit removes a container (a content control, a hyperlink, a tracked change), a
// marker inside it whose partner sits outside must stay, or the partner is left without one.
// A pair that starts and ends inside the removed container goes with it, as the range it
// marked is gone.

import { WML_NAMESPACE_URI } from '../package/ooxml-shared.ts';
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
function markerKey(node: OoxmlNode): { key: string; end: 'start' | 'end' | 'anchor' } | null {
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

export interface RetainOptions {
  /** Node ids to drop even when their partner stays, such as spent move-range markers. */
  readonly drop?: ReadonlySet<string>;
  /**
   * A control to keep as a shell around the markers it holds, such as one locked against
   * removal. Without it every control inside the removed content goes.
   */
  readonly keepShell?: (control: OoxmlElement) => boolean;
  /** Whether the survivors land in run content, where a comment's anchor run may stand. */
  readonly inline?: boolean;
}

/**
 * What stays of `removed` once an edit removes it: each range marker whose partner is not
 * inside it, each comment anchor run whose comment range is not inside it, and each control
 * `keepShell` names, emptied but for the markers it holds. In document order, with node ids
 * unchanged.
 */
export function retainedRangeMarkers(removed: OoxmlNode, options: RetainOptions = {}): OoxmlNode[] {
  const inline = options.inline ?? true;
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
      if (enclosed(marker.key)) return [];
      return marker.end === 'anchor' && !inline ? [] : [node];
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
  part: OoxmlPart,
  controlId: string,
  content: OoxmlElement | undefined,
  keepContent: boolean
): OoxmlNode[] {
  if (!content) return [];
  if (keepContent) return [...content.children];
  return retainedRangeMarkers(content, { inline: isInlineControl(part, controlId) });
}
