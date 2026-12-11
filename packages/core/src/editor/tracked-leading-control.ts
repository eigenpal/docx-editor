// Whether a suggested deletion from a paragraph start may propose the controls there whole.

import { findNode } from '../store/package/ooxml-edit.ts';
import { isOmmlEquationAtom } from '../store/package/omml-display.ts';
import type { OoxmlNode, OoxmlPart } from '../store/package/ooxml-tree.ts';
import { holdsRevisionContainer } from '../store/store/revision-container-presence.ts';
import { paragraphOffsetIndex } from '../store/store/tree-op-segments.ts';

const MAX_DEPTH = 64;

function holdsEquation(node: OoxmlNode, depth: number): boolean {
  if (node.kind === 'textValue' || depth > MAX_DEPTH) return false;
  return node.children.some(
    (child) =>
      child.kind !== 'textValue' && (isOmmlEquationAtom(child) || holdsEquation(child, depth + 1))
  );
}

/**
 * Whether a content control that starts at offset 0 of the paragraph holds a revision or an
 * equation. The store refuses to strike such a control whole: a `w:del` (CT_RunTrackChange,
 * ECMA-376 Part 1, §17.13.5.14) cannot hold another revision, and an equation's runs have no
 * deleted form. A deletion that does not say it reaches past the paragraph start strikes the
 * control from inside instead, so the gesture still proposes a change. Content nested past
 * `MAX_DEPTH` also answers true: the check cannot prove the controls there safe.
 *
 * The condition mirrors the whole-strike refusal in `applyDeleteTracked`
 * (`tree-op-tracked-delete.ts`). It may answer true where the store would strike whole, such as
 * for a formatting change inside the control; that only keeps the strike from inside. The tests
 * in `suggesting-paragraph-start-control-strike.test.ts` pin the agreement for revisions and
 * equations.
 */
export function leadingControlRefusesWholeStrike(part: OoxmlPart, paragraphId: string): boolean {
  const paragraph = findNode(part, paragraphId);
  if (!paragraph || paragraph.kind !== 'paragraph') return false;
  const offsets = paragraphOffsetIndex(paragraph);
  const visit = (node: OoxmlNode, depth: number): boolean => {
    if (node.kind === 'textValue') return false;
    if (depth > MAX_DEPTH) return true;
    if (node.kind === 'contentControl') {
      const span = offsets.spanOf(node);
      if (span?.start === 0 && (holdsRevisionContainer(node) || holdsEquation(node, 0)))
        return true;
    }
    return node.children.some((child) => visit(child, depth + 1));
  };
  return paragraph.children.some((child) => visit(child, 0));
}
