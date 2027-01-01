// Where an insertion lands right after a complex field that ends its paragraph.
//
// Split out of `tree-op-segments.ts`, which is at its line cap; it resolves every other
// insertion site and calls in here.

import { isInlineRunContainer } from '../package/ooxml-shared.ts';
import { isFldChar, parsedFieldSpansOf, type ParsedFieldSpan } from '../package/field-nodes.ts';
import type { OoxmlElement, OoxmlNode, OoxmlParagraphNode } from '../package/ooxml-tree.ts';
import { inlineContainersOf } from './tree-op-nodes.ts';
import {
  fieldInsertionEndAt,
  paragraphOffsetIndex,
  type InsertionSite,
  type ParagraphOffsetIndex,
  type Segment,
} from './tree-op-segments.ts';
import { noteReferenceEndingAt } from './note-typing-boundary.ts';

/** Keep typing outside a completed field or note reference, including shared runs. */
export function insertionSiteAfterAtom(
  paragraph: OoxmlParagraphNode,
  offset: number,
  owner: OoxmlNode | null,
  bias: 'left' | 'right'
): InsertionSite | null {
  const fields = parsedFieldSpansOf(paragraph);
  const endId =
    fieldInsertionEndAt(paragraph, offset, fields) ??
    (bias === 'left' ? noteReferenceEndingAt(paragraph, offset)?.node.id : undefined);
  const run = endId ? directParentOf(paragraph, endId) : null;
  const holds = (node: OoxmlNode): boolean =>
    node.id === run?.id || (node.kind !== 'textValue' && node.children.some(holds));
  if (run?.kind !== 'run' || (owner !== null && !holds(owner))) return null;
  const offsets = paragraphOffsetIndex(paragraph);
  if (owner !== null || offsets.spanOf(run)?.end !== offset) {
    return {
      kind: 'atRunIndex',
      run,
      index: run.children.findIndex((node) => node.id === endId) + 1,
    };
  }
  if (bias === 'right') {
    const next = wrappedRunAfterField(paragraph, offsets, offset, fields);
    if (next) return { kind: 'atBoundary', segment: next };
  }
  const exited =
    inlineContainersOf(paragraph, run.id)
      .filter((node) => offsets.spanOf(node)?.end === offset)
      .at(-1) ?? run;
  const holder = directParentOf(paragraph, exited.id) ?? paragraph;
  let index = holder.children.findIndex((node) => node.id === exited.id) + 1;
  while (holder.children[index]?.kind === 'bookmarkEnd') index += 1;
  return { kind: 'newRun', holder, index };
}

/**
 * A closing w:fldChar (CT_FldChar, §17.16.18) shares its offset with the next
 * run. A replacement can join a wrapped run, even when it starts with w:tab
 * or w:noBreakHyphen (CT_Empty, §§17.3.3.32, 17.3.3.18). Keep the field
 * boundary if that would enter a revision, a control, or another field.
 */
function wrappedRunAfterField(
  paragraph: OoxmlParagraphNode,
  offsets: ParagraphOffsetIndex,
  offset: number,
  fields: readonly ParsedFieldSpan[]
): Segment | null {
  const next = offsets.segments.find((segment) => segment.start === offset);
  if (!next?.runId || next.removeNodeIds) return null;
  let wrapped = false;
  for (const node of inlineContainersOf(paragraph, next.runId)) {
    if (offsets.spanOf(node)?.start !== offset || node.kind === 'hyperlink') continue;
    if (node.kind !== 'generic' || !isInlineRunContainer(node)) return null;
    wrapped = true;
  }
  if (!wrapped) return null;
  // A second FORMTEXT (§17.16.5.22) or an editable saved result has ordinary
  // text segments. At a shared edge, keep the insertion between the fields.
  for (const field of fields) {
    if (field.addressing === 'atomic') continue;
    const begin = offsets.spanOf(field.node);
    const endId = field.removeNodeIds.at(-1);
    const end = endId && offsets.spanOf(endId);
    if (begin && end && begin.start <= offset && offset < end.end) return null;
  }
  return next;
}

/** Direct element parent of one descendant within a paragraph. */
export function directParentOf(parent: OoxmlElement, id: string): OoxmlElement | null {
  for (const child of parent.children) {
    if (child.id === id) return parent;
    if (child.kind === 'textValue') continue;
    const found = directParentOf(child, id);
    if (found) return found;
  }
  return null;
}

/**
 * A new run after the `end` marker of a complex field that closes the paragraph's content.
 *
 * The field is one atom whose segment names its `begin` run, so the generic trailing rules
 * joined the paragraph's last run, which is the one holding `end`. Text written there sits in
 * the field's own closing run, and a field or picture written next to it breaks the field
 * shape every reader expects. The new run escapes wrappers that end with the field, such as
 * the insertion that proposed it, and stays before closing bookmarks.
 */
export function afterTrailingFieldEnd(
  paragraph: OoxmlParagraphNode,
  trailing: Segment,
  offset: number
): InsertionSite | null {
  if (!trailing.removeNodeIds) return null;
  const offsets = paragraphOffsetIndex(paragraph);
  for (let index = trailing.removeNodeIds.length - 1; index >= 0; index -= 1) {
    const id = trailing.removeNodeIds[index]!;
    const run = directParentOf(paragraph, id);
    if (run?.kind !== 'run') continue;
    if (!run.children.some((child) => child.id === id && isFldChar(child, 'end'))) continue;
    const exited =
      inlineContainersOf(paragraph, run.id)
        .filter((node) => offsets.spanOf(node)?.end === offset)
        .at(-1) ?? run;
    const holder = directParentOf(paragraph, exited.id) ?? paragraph;
    let at = holder.children.findIndex((node) => node.id === exited.id) + 1;
    while (holder.children[at]?.kind === 'bookmarkEnd') at += 1;
    return { kind: 'newRun', holder, index: at };
  }
  return null;
}
