/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/pro/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
/**
 * Range markers inside content an input already deletes.
 *
 * Both inputs compare in their accepted state. Accepting a deletion (`w:del`, ECMA-376 Part 1
 * 17.13.5.14, or `w:moveFrom`, 17.13.5.22, both CT_RunTrackChange) removes its content, and
 * with it every range marker the deletion holds. A bookmark (`w:bookmarkStart` 17.13.6.2 and
 * `w:bookmarkEnd` 17.13.6.1, CT_Bookmark and CT_MarkupRange) or a comment range
 * (`w:commentRangeStart` 17.13.4.4 and `w:commentRangeEnd` 17.13.4.3, CT_MarkupRange) can have
 * its other end outside the deletion, and a comment keeps its anchor in a reference run
 * (`w:commentReference` 17.13.4.5, CT_Markup). Each start needs its end with the same `w:id`,
 * and each comment needs its reference. So the markers and comment references of deleted
 * content move out of the deletion to the place where the deleted content was, before the
 * input is accepted. The deleted content itself still goes.
 */
import type { OoxmlNode, OoxmlPart } from '@docx-editor.dev/core/store';

type Element = Exclude<OoxmlNode, { kind: 'textValue' }>;

const WML = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** Zero-width markers that pair by `w:id` across content. */
function isPairedMarker(node: Element): boolean {
  switch (node.kind) {
    case 'bookmarkStart':
    case 'bookmarkEnd':
    case 'commentRangeStart':
    case 'commentRangeEnd':
      return true;
    case 'generic':
      return (
        node.namespaceUri === WML &&
        (node.localName === 'permStart' || node.localName === 'permEnd')
      );
    default:
      return false;
  }
}

const isDeletion = (node: Element) =>
  node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom';

/** A copy of a node and its subtree under new node ids, so that it can sit beside the original. */
function copied(node: OoxmlNode, suffix: string): OoxmlNode {
  if (node.kind === 'textValue') return { ...node, id: `${node.id}${suffix}` };
  return {
    ...node,
    id: `${node.id}${suffix}`,
    children: node.children.map((child) => copied(child, suffix)),
  } as OoxmlNode;
}

/**
 * Deleted content without its markers and comment references, which go to `out` in document
 * order. A reference run stays in the deletion with its other content; a copy holds its
 * properties and references.
 */
function stripped(node: Element, out: OoxmlNode[]): Element {
  let changed = false;
  const children: OoxmlNode[] = [];
  for (const child of node.children) {
    if (child.kind === 'textValue') {
      children.push(child);
    } else if (isPairedMarker(child)) {
      out.push(child);
      changed = true;
    } else if (
      child.kind === 'run' &&
      child.children.some((item) => item.kind === 'commentReference')
    ) {
      out.push(
        copied(
          {
            ...child,
            children: child.children.filter(
              (item) => item.kind === 'runProperties' || item.kind === 'commentReference'
            ),
          } as OoxmlNode,
          '~reference'
        )
      );
      children.push({
        ...child,
        children: child.children.filter((item) => item.kind !== 'commentReference'),
      } as OoxmlNode);
      changed = true;
    } else {
      const next = stripped(child, out);
      if (next !== child) changed = true;
      children.push(next);
    }
  }
  return changed ? ({ ...node, children } as Element) : node;
}

function hoisted(node: Element): Element {
  let changed = false;
  const children: OoxmlNode[] = [];
  for (const child of node.children) {
    if (child.kind === 'textValue') {
      children.push(child);
      continue;
    }
    if (isDeletion(child)) {
      const markers: OoxmlNode[] = [];
      const rest = stripped(child, markers);
      if (markers.length > 0) changed = true;
      // A deletion left with nothing but white space between its elements goes.
      if (rest.children.some((item) => item.kind !== 'textValue') || markers.length === 0)
        children.push(rest);
      children.push(...markers);
      continue;
    }
    const next = hoisted(child);
    if (next !== child) changed = true;
    children.push(next);
  }
  return changed ? ({ ...node, children } as Element) : node;
}

/**
 * The part with the range markers and comment references of its deleted content moved beside
 * that content, or the same part when no deletion holds one.
 */
export function keepDeletedMarkers(part: OoxmlPart): OoxmlPart {
  const root = hoisted(part.root as Element);
  return root === part.root ? part : { ...part, root: root as OoxmlPart['root'] };
}
