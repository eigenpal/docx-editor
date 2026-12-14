import { translateParagraphFragment } from './paragraph-frame.ts';
import { paragraphIsRtl } from './rtl-paragraph.ts';
import type {
  BlockFragmentRecord,
  LayoutBox,
  ParagraphFragmentRecord,
} from './semantic-records.ts';

/**
 * In a header or footer (w:hdr and w:ftr, CT_HdrFtr, ECMA-376 Part 1, 17.10.4
 * and 17.10.3), the first passage beside a centered w:framePr (CT_FramePr,
 * 17.3.1.11) ends at the frame's left edge less w:hSpace. For w:wrap="around"
 * or "auto" (ST_Wrap, 17.18.104), apply w:jc (CT_Jc, 17.3.1.13) inside it.
 * Only move an entire line that fits even when the page field grows. Preserve
 * the story's height and translate the caret positions with the text.
 */
export function lineBeforeCenteredFrame(
  blocks: readonly BlockFragmentRecord[],
  box: LayoutBox,
  right: number,
  safeRight: number
): ParagraphFragmentRecord | undefined {
  const [anchor] = blocks;
  if (
    blocks.length !== 1 ||
    anchor?.kind !== 'paragraph' ||
    (anchor.alignment !== 'right' && anchor.alignment !== 'center') ||
    anchor.lines.length !== 1 ||
    anchor.marker ||
    anchor.borders?.length ||
    anchor.bottomBorder ||
    anchor.shading ||
    paragraphIsRtl(anchor.props) ||
    Object.values(anchor.indent).some((value) => value !== 0)
  )
    return undefined;
  const line = anchor.lines[0]!;
  if (
    line.drawings?.length ||
    line.box.y >= box.y + box.height ||
    line.box.y + line.box.height <= box.y ||
    line.box.x !== 0 ||
    right >= line.box.width ||
    line.spans.some((span) => span.fieldAtom || span.text.includes('\t'))
  )
    return undefined;
  let end = line.contentX;
  for (const span of line.spans) end = Math.max(end, span.box.x + span.box.width);
  if (end === line.contentX || end - line.contentX > safeRight) return undefined;
  const dx = (right - line.box.width) / (anchor.alignment === 'center' ? 2 : 1);
  const moved = translateParagraphFragment(anchor, dx, 0);
  return {
    ...anchor,
    lines: [{ ...moved.lines[0]!, box: { ...line.box, width: right } }],
  };
}
