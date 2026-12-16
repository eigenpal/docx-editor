import { flowCheckpointsMatch } from './flow-checkpoint.ts';
import { isOutOfFlowFragment } from './fragment-flow.ts';
import type { FlowCheckpoint, LayoutSession } from './layout-session.ts';
import type { SectionPrepass } from './section-prepass-types.ts';
import type { LayoutBox, PageRecord } from './semantic-records.ts';
import { editableTableParagraph } from './table-ordinary-paragraph.ts';

function sameBox(a: LayoutBox, b: LayoutBox): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * A w:p (CT_P, ECMA-376 Part 1 §17.3.1.22) above an unchanged
 * w:tbl (CT_Tbl, §17.4.37) may have new text but leave its first row
 * exactly where it was. Use the newly placed paragraphs and retain the
 * table only when it closes this page. The next checkpoint must already
 * be on another page, so it cannot refer to any of the replaced paragraphs.
 */
export function tableOpeningPage(
  before: SectionPrepass,
  after: SectionPrepass,
  index: number,
  session: LayoutSession,
  current: FlowCheckpoint
): PageRecord | undefined {
  if (after.prepared.length !== session.keys.length) return undefined;
  // A lone text-anchored w:tblpPr (CT_TblPPr, ECMA-376 Part 1
  // §17.4.57) that broke across pages was placed in row flow. The
  // checks below exclude a wrapped or out-of-flow first fragment.
  // Keep the anchor and its admission policy. A second float can
  // share the anchor or change which table precedes it.
  const anchors = after.positioned.positionedTables;
  const oldAnchors = before.positioned.positionedTables;
  if (anchors.length !== oldAnchors.length || anchors.length > 1) return undefined;
  const anchor = anchors[0];
  if (anchor) {
    const prior = oldAnchors[0]!;
    if (
      anchor.sourceIndex !== index ||
      prior.sourceIndex !== index ||
      anchor.table !== prior.table ||
      anchor.anchorId !== prior.anchorId ||
      anchor.float.vertAnchor !== 'text' ||
      anchor.float.ySpec ||
      anchor.float.yPt < (anchor.float.distances?.top ?? 0) ||
      before.positioned.positionedTablePolicy.get(anchor.table.id) !==
        after.positioned.positionedTablePolicy.get(anchor.table.id)
    )
      return undefined;
  }
  const old = session.checkpoints[index];
  const next = session.checkpoints[index + 1];
  const page = session.previous?.pages[current.pageCount];
  const table = after.prepared[index];
  const previous = before.prepared[index];
  const prefix = current.pageFragments;
  const placed = page?.fragments[prefix.length];
  if (
    !old ||
    !next ||
    !page ||
    old.pageCount !== current.pageCount ||
    next.pageCount <= old.pageCount ||
    old.lineCounter !== current.lineCounter ||
    old.pageFragments.length !== prefix.length ||
    page.fragments.length !== prefix.length + 1 ||
    placed?.kind !== 'table' ||
    placed.floatingWrap ||
    isOutOfFlowFragment(placed) ||
    table?.kind !== 'table' ||
    previous?.kind !== 'table' ||
    table.table !== previous.table ||
    placed.tableId !== table.table.id ||
    page.anchoredDrawings?.length ||
    current.pendingParagraphFrames ||
    current.pendingAnchoredDrawings.length ||
    current.deferredAnchoredDrawings.length ||
    current.heldTablePages ||
    !flowCheckpointsMatch(old, { ...current, pageFragments: old.pageFragments })
  )
    return undefined;
  // A page may have post-processed fragments or carry the end of a split
  // paragraph. Compare complete paragraph and line boxes. Keep the
  // current spans, including inline w:ins and w:del (CT_RunTrackChange,
  // ECMA-376 Part 1 §§17.13.5.18, 17.13.5.14).
  for (let i = 0; i < prefix.length; i++) {
    const a = old.pageFragments[i]!;
    const b = prefix[i]!;
    const at = index - prefix.length + i;
    const prior = before.prepared[at];
    const entry = after.prepared[at];
    if (
      a !== page.fragments[i] ||
      a.kind !== 'paragraph' ||
      b.kind !== 'paragraph' ||
      a.id !== b.id ||
      a.paragraphId !== b.paragraphId ||
      a.fragmentIndex !== 0 ||
      b.fragmentIndex !== 0 ||
      !a.paragraphEnd ||
      !b.paragraphEnd ||
      prior?.kind !== 'paragraph' ||
      entry?.kind !== 'paragraph' ||
      prior.frame ||
      entry.frame ||
      prior.paragraph.id !== a.paragraphId ||
      entry.paragraph.id !== b.paragraphId ||
      !editableTableParagraph(prior.paragraph) ||
      !editableTableParagraph(entry.paragraph) ||
      !sameBox(a.box, b.box) ||
      a.lines.length !== b.lines.length ||
      a.lines.some((line, j) => !sameBox(line.box, b.lines[j]!.box))
    )
      return undefined;
  }
  return { ...page, fragments: [...prefix, placed] };
}
