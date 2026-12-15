import { carryControlsAcrossTextEdit } from '../package/content-control-nodes.ts';
import { carryNoteReferencesAcrossTextEdit } from '../package/note-references.ts';
import {
  cachedUniqueNode,
  replaceChildren,
  type EditOptions,
  type OoxmlEditResult,
} from '../package/ooxml-edit.ts';
import type {
  OoxmlElement,
  OoxmlNode,
  OoxmlParagraphNode,
  OoxmlPart,
} from '../package/ooxml-tree.ts';
import { carrySplitParaIds } from '../package/para-id.ts';
import { carryTocsAcrossBodySplit } from '../package/toc-detect.ts';
import { carryFieldDepthsAfterParagraphEdit } from './cross-paragraph-field.ts';

/**
 * Replace one w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) with two.
 * In the direct w:body (CT_Body, §17.2.2) of w:document (CT_Document,
 * §17.2.3), the other paragraphs keep their ancestry and order.
 * Each scan checks its own dependencies against the actual replacement.
 */
export function replaceSplitParagraph(
  part: OoxmlPart,
  parent: OoxmlElement,
  original: OoxmlParagraphNode,
  head: OoxmlNode,
  tail: OoxmlNode,
  options?: EditOptions
): OoxmlEditResult {
  const siblings: readonly OoxmlNode[] = parent.children;
  const index =
    cachedUniqueNode(part.root, original.id) === original ? siblings.indexOf(original) : -1;
  if (index < 0) {
    const children = parent.children.flatMap((child) =>
      child.id === original.id ? [head, tail] : [child]
    );
    return replaceChildren(part, parent.id, children, options);
  }
  const children = parent.children.slice();
  children.splice(index, 1, head, tail);
  const result = replaceChildren(part, parent.id, children, options);
  if (
    !result.ok ||
    parent.kind !== 'body' ||
    part.root.kind !== 'document' ||
    !part.root.children.includes(parent)
  )
    return result;
  const root = result.part.root;
  const first = cachedUniqueNode(root, head.id);
  const second = cachedUniqueNode(root, tail.id);
  if (first?.kind !== 'paragraph' || second?.kind !== 'paragraph') return result;
  const body = cachedUniqueNode(root, parent.id);
  if (body?.kind === 'body') carryTocsAcrossBodySplit(parent, body, original, first, second);
  carrySplitParaIds(part.root, root, original, first, second);
  carryControlsAcrossTextEdit([part.root, parent, original], first, root, second);
  carryFieldDepthsAfterParagraphEdit(part, original, result.part, second);
  carryNoteReferencesAcrossTextEdit(part, original, result.part, second);
  return result;
}
