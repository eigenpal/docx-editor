import { WML_NAMESPACE_URI } from '@docx-editor.dev/core/store';
import { extendedFlowKey } from './flow-key-intern.ts';
import { paragraphBreaksBefore } from './paragraph-style.ts';
import { isInertMarker } from './section-mark-break.ts';
import type { PositionedTableAnchor } from './table-float-position.ts';
import type { PreparedBlock } from './section-prepass-types.ts';

/**
 * A w:lastRenderedPageBreak (CT_Empty, ECMA-376 Part 1, 17.3.3.13) records
 * earlier pagination. Use it only to place a bare w:p (CT_P, 17.3.1.22)
 * that already straddles the bottom margin. It never forces a page break.
 *
 * The next w:r (CT_R, 17.3.2.25) must start with the record immediately
 * followed by w:t (CT_Text, 17.3.3.31). A record before a break or within
 * text says nothing about the preceding mark. A w:tbl (CT_Tbl, 17.4.37)
 * contributes its first visible paragraph in the active revision view.
 */
function savedBreakAfterMark(before: PreparedBlock, after: PreparedBlock | undefined): boolean {
  if (
    before.kind !== 'paragraph' ||
    !after ||
    before.frame ||
    before.keeps.keepNext ||
    // A hanging w:ind (CT_Ind, 17.3.1.12) can mark a list spacer even without numbering.
    before.indent.hanging ||
    before.listItem ||
    before.spacing.before ||
    !before.paragraph.children.every(
      (child) =>
        child.kind === 'paragraphProperties' ||
        child.kind === 'bookmarkStart' ||
        child.kind === 'bookmarkEnd'
    )
  )
    return false;
  // A frame floats. An explicit w:pageBreakBefore (CT_OnOff, ECMA-376 Part 1,
  // 17.3.1.23) starts its own page, independent of where this mark lands.
  if (after.kind === 'paragraph' && (after.frame || paragraphBreaksBefore(after.props)))
    return false;
  const paragraph = after.kind === 'table' ? after.opening?.paragraph : after.paragraph;
  const run = paragraph?.children.find(
    (child) =>
      child.kind !== 'paragraphProperties' &&
      child.kind !== 'bookmarkStart' &&
      child.kind !== 'bookmarkEnd' &&
      !isInertMarker(child)
  );
  if (run?.kind !== 'run') return false;
  const start = run.children[0]?.kind === 'runProperties' ? 1 : 0;
  const marker = run.children[start];
  const text = run.children[start + 1];
  return (
    marker?.kind === 'generic' &&
    marker.namespaceUri === WML_NAMESPACE_URI &&
    marker.localName === 'lastRenderedPageBreak' &&
    marker.children.length === 0 &&
    text?.kind === 'text' &&
    text.children.some((child) => child.value.length > 0)
  );
}

/** Changing the opening run can also move the preceding empty paragraph. */
export function savedBreakFlowKeys(
  keys: string[],
  prepared: readonly PreparedBlock[],
  positioned: readonly PositionedTableAnchor[]
): { keys: string[]; savedMarks: ReadonlySet<number> } {
  const savedMarks = new Set<number>();
  for (let i = 0; i + 1 < prepared.length; i++) {
    if (savedBreakAfterMark(prepared[i]!, prepared[i + 1])) savedMarks.add(i);
  }
  // A floating table does not open the next line. Its anchor must also keep
  // its own fit rule, even if the anchor paragraph contains no runs.
  if (savedMarks.size && positioned.length) {
    const anchors = new Set(positioned.map((item) => item.anchorId));
    for (const item of positioned) savedMarks.delete(item.sourceIndex - 1);
    for (const index of savedMarks) {
      const before = prepared[index]!;
      if (before.kind === 'paragraph' && anchors.has(before.paragraph.id)) savedMarks.delete(index);
    }
  }
  if (!savedMarks.size) return { keys, savedMarks };
  const flow = [...keys];
  for (const i of savedMarks) flow[i] = extendedFlowKey(keys[i]!, '~savedBreak', '');
  return { keys: flow, savedMarks };
}
