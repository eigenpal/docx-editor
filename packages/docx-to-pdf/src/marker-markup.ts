/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import {
  mapSymbolPuaText,
  type LayoutBox,
  type ListMarkerChangeRecord,
  type ListMarkerPieceRecord,
  type ListMarkerRecord,
  type SemanticSpanVisit,
} from '@docx-editor.dev/core/layout';

/** A marker without pieces paints as one piece. */
export function markerPiece({ text, style, box }: ListMarkerRecord): ListMarkerPieceRecord {
  return { text, style, box };
}

/**
 * A w:lvlText glyph (CT_LevelText, ECMA-376 Part 1, 17.9.11) can keep its
 * private code in the embedded font. Copy the Unicode character from the
 * font mapping, followed by a space only for a painted w:suff gap
 * (CT_LevelSuffix, 17.9.28).
 */
export function markerLogicalText(text: string, family: string | null, gap: boolean): string {
  const label = mapSymbolPuaText(text, family);
  return gap ? label + ' ' : label;
}

/**
 * The revisions a list number shows. The number belongs to the paragraph mark, so it shows the
 * mark's insertion or deletion; a formatting change to the mark leaves it unmarked.
 */
export function markerRevisions(visit: SemanticSpanVisit) {
  // A changed marker carries the mark's revisions, which a split paragraph's last fragment holds.
  const mark = visit.paragraph.marker?.markRevisions ?? visit.paragraph.markRevisions;
  const revisions = mark?.filter(({ kind }) => kind !== 'format');
  return revisions?.length ? revisions : undefined;
}

/** The revision of a list number that only moved: the kind of change, with no author. */
const MOVED_NUMBER = {
  removed: Object.freeze({ kind: 'delete', id: '', author: '', nodeId: '' } as const),
  added: Object.freeze({ kind: 'insert', id: '', author: '', nodeId: '' } as const),
};

/** Whether `revision` is that of a list number that only moved, which has no author. */
export function isMovedNumberRevision(revision: object): boolean {
  return revision === MOVED_NUMBER.removed || revision === MOVED_NUMBER.added;
}

/**
 * The revision one side of a changed list number shows (`ListMarkerRecord.change`): the
 * paragraph mark's own removal or insertion, else the kind alone. A number that other
 * paragraphs moved has no revision of its own, so it takes no author.
 */
export function markerSideRevisions(visit: SemanticSpanVisit, side: keyof ListMarkerChangeRecord) {
  const removed = side === 'removed';
  // A paragraph that spans pages holds its marker on its first fragment and its mark's
  // revisions on its last, so the changed marker carries them.
  const markRevisions = visit.paragraph.marker?.markRevisions ?? visit.paragraph.markRevisions;
  const own = markRevisions?.find(({ kind }) =>
    removed ? kind === 'delete' || kind === 'moveFrom' : kind === 'insert' || kind === 'moveTo'
  );
  return [own ?? MOVED_NUMBER[side]];
}

/**
 * Where a list number paints, in absolute points. When the number shows a revision, its marks
 * run on across the gap after it, up to the paragraph's text, since that gap belongs to the
 * number. Only the piece before the gap runs on: a number in one piece, or the last piece of a
 * changed number. A right-to-left number's gap is on its left, so it never runs on.
 */
export function markerMarkBox(
  visit: SemanticSpanVisit,
  box: LayoutBox,
  beforeGap: boolean
): LayoutBox {
  const x = box.x + visit.storyOrigin.x;
  const placed = { ...box, x, y: box.y + visit.storyOrigin.y };
  // The w:suff gap (CT_LevelSuffix, ECMA-376 Part 1 §17.9.28) follows the
  // proposed number even when another paragraph caused the change.
  if (!beforeGap || (!visit.paragraph.marker?.change && !markerRevisions(visit))) return placed;
  const gap = visit.absoluteBox.x - (x + box.width);
  return gap > 0 ? { ...placed, width: box.width + gap } : placed;
}
