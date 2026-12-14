// A w:tc (CT_Tc, ECMA-376 Part 1 §17.4.65) with one ordinary w:p
// (CT_P, §17.3.1.22). The measured lines own the original placement.
// Evicting them releases it, and even an equal replacement must place again.
import type { PendingLine } from './pending-line.ts';
import type { ParagraphFragmentRecord } from './semantic-records.ts';

export const singleCellPlacements = new WeakMap<
  readonly PendingLine[],
  {
    readonly fragment: ParagraphFragmentRecord;
    readonly originX: number;
  }
>();

// Stamping a new line id is harmless. Moving the text, even with the
// same break key, requires fresh alignment. Check the original spans.
export function keptCellLine(
  lines: readonly PendingLine[],
  block: ParagraphFragmentRecord,
  originX: number,
  available: number
): boolean {
  const placed = singleCellPlacements.get(lines);
  if (!placed || placed.originX !== originX) return false;
  const original = placed.fragment;
  const line = block.lines[0]!;
  const first = original.lines[0]!;
  return (
    original.range === block.range &&
    block.lines.length === 1 &&
    original.box.width === available &&
    block.box.width === available &&
    block.box.x === original.box.x &&
    line.box === first.box &&
    line.contentX === first.contentX &&
    line.spans === first.spans
  );
}
