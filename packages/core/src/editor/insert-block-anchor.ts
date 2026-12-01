// Where Insert › Table and Insert › Table of Contents place their block, from the caret.
import type { OoxmlPart } from '../store/package/ooxml-tree.ts';
import { paragraphTextOf } from '../store/store/tree-op-apply.ts';
import { nextParagraphSibling } from '../store/store/table-authoring-plan.ts';
import { blockBeforeInsideFieldCodes, splitInsideFieldCodes } from '../layout/field-code-marks.ts';
import type { SemanticPosition } from '../layout/semantic-interaction.ts';
import { partOfNodeId } from './surface-scope.ts';
import { tocBlockAnchor, tocParagraphRanges } from './surface-toc-ranges.ts';

/** The `insertTable` and `insertToc` op fields that say where the block goes. */
export interface InsertBlockAnchor {
  readonly beforeParagraphId: string;
  readonly splitAt?: number;
}

/**
 * Where a block inserted at the caret goes, or null when no place is valid.
 *
 * A table (`w:tbl`, `CT_Tbl`, ECMA-376 Part 1, 17.4.37) and a table of contents (a `TOC`
 * field, 17.16.5.68, in a block content control, `w:sdt`, `CT_SdtBlock`, 17.5.2.29) are
 * blocks, so they go between paragraphs (`w:p`, `CT_P`, 17.3.1.22). The caret position
 * picks the boundary:
 *
 * - At the start of the paragraph, or in an empty one: before the paragraph.
 * - At its end: before the next paragraph in the same container. When none follows, when
 *   the mark ends a section (`w:sectPr`, `CT_SectPr`, 17.6.18), or when the mark carries a
 *   tracked revision, the paragraph is split at its end instead, and an empty paragraph
 *   follows the block. The block then stays in the paragraph's section and container.
 * - Inside the text: the paragraph is split at the caret, and the block goes between.
 *
 * A caret in a table of contents, or in field codes that continue over several paragraphs,
 * keeps the earlier anchor: the block goes before the line, or after a closing line.
 * `lineFirstOf` gives that anchor's paragraph (`hiddenMarks.lineFirst`). The rules read the
 * part of the caret's story: the body, a header or footer, or a note.
 */
export function insertBlockAnchor(
  session: Parameters<typeof partOfNodeId>[0],
  head: SemanticPosition,
  lineFirstOf: (position: SemanticPosition) => string
): InsertBlockAnchor | null {
  const { paragraphId, offset } = head;
  const part: OoxmlPart = partOfNodeId(session, paragraphId) ?? session.part();
  const lineFirst = lineFirstOf(head);
  const lineAnchor = (): InsertBlockAnchor | null => {
    const before = tocBlockAnchor(part, lineFirst);
    return before === null ? null : { beforeParagraphId: before };
  };
  if (lineFirst !== paragraphId) return lineAnchor();
  if (tocParagraphRanges(part).some((range) => range.paragraphId === paragraphId)) {
    return lineAnchor();
  }
  const length = paragraphTextOf(part, paragraphId)?.length ?? 0;
  if (offset <= 0 || length === 0) return { beforeParagraphId: paragraphId };
  const at = Math.min(offset, length);
  if (at === length) {
    const next = nextParagraphSibling(part, paragraphId);
    if (next !== undefined && !blockBeforeInsideFieldCodes(part, next)) {
      return { beforeParagraphId: next };
    }
  }
  // A split inside field codes would add a paragraph mark between a complex field's
  // `w:fldChar` begin and separate (17.16.18). The block then goes before the paragraph.
  if (splitInsideFieldCodes(part, paragraphId, at)) return { beforeParagraphId: paragraphId };
  return { beforeParagraphId: paragraphId, splitAt: at };
}
