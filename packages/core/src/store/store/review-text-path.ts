import {
  DRAWING,
  FIELD,
  MOVE_START,
  NESTED_PARAGRAPH,
  paragraphContentFlags,
} from '../package/paragraph-content-flags.ts';
import type { OoxmlElement, OoxmlNode, OoxmlPart } from '../package/ooxml-tree.ts';
import { paragraphNestsParagraphs } from './review-paragraph-order.ts';
import { movedMarkOf } from './revision-table-moved-rows.ts';
import { paragraphsWithOrdinaryMoves } from './revision-move-ranges.ts';

/** Exactly one child changed, in place, with the same element and attributes. */
export function changedChild(
  a: OoxmlElement,
  b: OoxmlElement
): [OoxmlElement, OoxmlElement] | null {
  if (a.children.length !== b.children.length) return null;
  let pair: [OoxmlElement, OoxmlElement] | null = null;
  for (let i = 0; i < a.children.length; i++) {
    const left = a.children[i]!;
    const right = b.children[i]!;
    if (left === right) continue;
    if (
      pair ||
      left.kind === 'textValue' ||
      right.kind === 'textValue' ||
      left.kind !== right.kind ||
      left.id !== right.id ||
      left.attributes !== right.attributes ||
      left.namespaceBindings !== right.namespaceBindings
    )
      return null;
    pair = [left, right];
  }
  return pair;
}

// w:r with w:t (CT_R, CT_Text, ECMA-376 Part 1 §§17.3.2.25, 17.3.3.31).
export function plainRun(node: OoxmlNode): boolean {
  return (
    node.kind === 'run' &&
    node.children.every((child) => child.kind === 'runProperties' || child.kind === 'text')
  );
}

/** Both roots have the same direct path to one edited paragraph. */
export function reviewTextPath(
  before: OoxmlPart,
  after: OoxmlPart,
  formattingDecision?: (old: OoxmlElement, next: OoxmlElement) => boolean
) {
  const body = changedChild(before.root, after.root);
  if (!body || body[0].kind !== 'body') return null;
  let pair = changedChild(body[0], body[1]);
  if (!pair) return null;
  const block = pair[0];
  let rowMarker: string | undefined;
  if (block.kind === 'table') {
    // Direct w:tbl/w:tr/w:tc only (CT_Tbl, CT_Row, CT_Tc, §§17.4.37, 17.4.78, 17.4.65).
    const row = changedChild(pair[0], pair[1]);
    if (row?.[0].kind !== 'tableRow') return null;
    // w:trPr/w:ins or w:del (CT_TrackChange, §§17.13.5.17, 17.13.5.12).
    for (const properties of row[0].children) {
      if (properties.localName !== 'trPr') continue;
      for (const marker of properties.children) {
        if (
          marker.kind === 'textValue' ||
          (marker.localName !== 'ins' && marker.localName !== 'del')
        )
          continue;
        if (rowMarker !== undefined) return null;
        rowMarker = marker.id;
      }
    }
    const cell = changedChild(row[0], row[1]);
    if (cell?.[0].kind !== 'tableCell') return null;
    pair = changedChild(cell[0], cell[1]);
  }
  if (!pair) return null;
  const [old, next] = pair;
  if (old.kind !== 'paragraph' || next.kind !== 'paragraph') return null;
  const flags = paragraphContentFlags(old) | paragraphContentFlags(next);
  // Only a proved decision on the properties of direct text runs can
  // leave w:fldChar (CT_FldChar, §17.16.18) and w:drawing (CT_Drawing,
  // §17.3.3.9) in place. Keep the stricter test for all text edits.
  const formatting = block === old && formattingDecision?.(old, next) === true;
  if (!formatting && flags & (MOVE_START | FIELD | DRAWING)) return null;
  // The saved properties in w:pPrChange (CT_PPrChange, §17.13.5.29) also
  // set the conservative nesting flag. Check for an actual nested paragraph.
  if (flags & NESTED_PARAGRAPH && (paragraphNestsParagraphs(old) || paragraphNestsParagraphs(next)))
    return null;
  // Moves can show plain text from between the markers. Moved rows also
  // depend on w:moveFrom/w:moveTo marks (CT_TrackChange, §§17.13.5.21, 17.13.5.26).
  const moves = paragraphsWithOrdinaryMoves(before.root);
  if (moves === 'everywhere' || moves.has(old.id) || movedMarkOf(old)) return null;
  return { old, next, block, rowMarker, formatting };
}
