// Whether a content control holds a suggested value beside its prompt.

import type { OoxmlElement, OoxmlNode } from './ooxml-tree.ts';

const isInsertion = (node: OoxmlNode): boolean =>
  node.kind === 'revisionInsert' || node.kind === 'revisionMoveTo';

const isDeletion = (node: OoxmlNode): boolean =>
  node.kind === 'revisionDelete' || node.kind === 'revisionMoveFrom';

const childNamed = (node: OoxmlNode | undefined, localName: string): OoxmlElement | undefined =>
  node && node.kind !== 'textValue'
    ? (node.children as readonly OoxmlNode[]).find(
        (child): child is OoxmlElement =>
          child.kind !== 'textValue' && child.localName === localName
      )
    : undefined;

/** A suggested paragraph mark (`w:ins` in `w:rPr`, ECMA-376 Part 1, §17.13.5.20). */
const hasInsertedMark = (paragraph: OoxmlNode): boolean =>
  childNamed(childNamed(childNamed(paragraph, 'pPr'), 'rPr'), 'ins') !== undefined;

const showsContent = (run: OoxmlElement): boolean =>
  (run.children as readonly OoxmlNode[]).some(
    (child) =>
      child.kind !== 'textValue' &&
      child.kind !== 'runProperties' &&
      (child.kind !== 'text' ||
        child.children.some((text) => text.kind === 'textValue' && text.value.length > 0))
  );

/**
 * Whether `control` holds a pending insertion beside its prompt. A control keeps
 * `w:showingPlcHdr` (ECMA-376 Part 1, §17.5.2.39) during a suggestion when nothing else says that
 * the struck text is its prompt. The suggested content is the value of the control, so a direct
 * edit must not replace it. An insertion that is all the content proposes the prompt itself.
 */
export function holdsPendingValue(control: OoxmlNode): boolean {
  let inserted = false;
  let prompt = false;
  const pending = [{ node: control, within: false }];
  for (let next = pending.pop(); next && !(inserted && prompt); next = pending.pop()) {
    const { node, within } = next;
    if (node.kind === 'textValue') continue;
    if (node.kind === 'run') {
      if (!showsContent(node)) continue;
      if (within) inserted = true;
      else prompt = true;
      continue;
    }
    if (isDeletion(node)) {
      // A deletion in an insertion proposes nothing.
      if (!within) prompt = true;
      continue;
    }
    if (node.kind === 'paragraph' && hasInsertedMark(node)) inserted = true;
    const inside = within || isInsertion(node);
    for (const child of node.children) pending.push({ node: child, within: inside });
  }
  return inserted && prompt;
}
