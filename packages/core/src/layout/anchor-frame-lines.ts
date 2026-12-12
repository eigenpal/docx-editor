// Anchor framing for a paragraph fragment's anchors. Extracted from the story loop in
// semantic-layout so that file stays inside its line budget.

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import {
  publishAnchoredDrawingsForParagraph,
  type AnchoredDrawingRecord,
} from './drawing-layout.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import { availableTextIntervalsOnScanline } from './drawing-wrap.ts';
import type { PreparedBlock } from './section-prepass-types.ts';
import type { LayoutBox, LineRecord, ParagraphFragmentRecord } from './semantic-records.ts';

/**
 * The lines and paragraph box a fragment's anchors resolve against: its own placed lines. Each
 * fragment publishes the anchors its lines hold, so an anchor on a later page measures from the
 * top of the paragraph's part on that page.
 *
 * `positionV relativeFrom="paragraph"` measures from where the paragraph would begin without the
 * wrapping bands that pushed its first line down (`bandSkip`): its own, whose displacement the
 * picture would otherwise chase, and inherited ones alike. `relativeFrom="line"` on the first
 * line measures from the top of the space and border above that line, after the band push, or
 * before it in legacy modes (`lineBeforeBandPush`, `lineAnchorsBeforeBandPush`).
 */
export function fragmentAnchorFrame(input: {
  readonly pending: readonly LineRecord[];
  readonly top: number;
  readonly height: number;
  readonly column: { readonly x: number; readonly width: number };
  readonly indentLeft: number;
  readonly available: number;
  /** How far an earlier band displaced this paragraph on the page. */
  readonly displacement: number;
  readonly bandSkip: number;
  readonly lineBeforeBandPush: boolean;
}): { readonly lines: readonly LineRecord[]; readonly paragraphBox: LayoutBox } {
  const { pending, top, bandSkip } = input;
  const y = top - bandSkip - input.displacement;
  const x = input.column.x + input.indentLeft;
  const [first, ...rest] = pending;
  const lineTop = input.lineBeforeBandPush ? top - bandSkip : top;
  const lines =
    first && first.box.y !== lineTop
      ? [
          {
            ...first,
            box: { ...first.box, y: lineTop, height: first.box.y + first.box.height - lineTop },
          },
          ...rest,
        ]
      : pending;
  return { lines, paragraphBox: { x, y, width: input.available, height: input.height } };
}

type AnchorInputs = Parameters<typeof publishAnchoredDrawingsForParagraph>[0];

/**
 * A frame moves with its next body paragraph. Wait for the final frame box
 * before resolving wp:positionH relative to the column (CT_PosH, ECMA-376
 * Part 1 §20.4.2.10, ST_RelFromH §20.4.3.4) and wp:positionV relative to
 * the paragraph (CT_PosV, §20.4.2.11, ST_RelFromV §20.4.3.5).
 */
export function paragraphAnchorPublishers(
  prepared: readonly PreparedBlock[],
  anchorScope: Pick<AnchorInputs, 'displayMode' | 'revisionAuthorFilter' | 'layoutTextboxStory'> & {
    drawingLayout: AnchorInputs['drawingLayout'] | undefined;
  },
  anchorFrameBase: () => AnchorInputs['frameBase'],
  pageContentClip: () => LayoutBox,
  measurer: NonNullable<AnchorInputs['measurer']>,
  sourceOrderOf: AnchorInputs['sourceOrderOf'],
  collectAnchoredDrawings: (records: readonly AnchoredDrawingRecord[]) => void
) {
  const publishPictures = (
    paragraph: OoxmlElement,
    fragment: Pick<ParagraphFragmentRecord, 'box' | 'lines'>,
    columnBox: LayoutBox,
    fragmentRange?: { start: number; end: number },
    zones?: readonly ExclusionZone[]
  ) => {
    if (!anchorScope.drawingLayout) return;
    collectAnchoredDrawings(
      publishAnchoredDrawingsForParagraph({
        ...anchorScope,
        paragraph,
        paragraphId: paragraph.id,
        paragraphBox: fragment.box,
        lines: fragment.lines,
        columnBox,
        ...legacyPassageColumns(fragment, paragraph.id, columnBox, zones),
        ...(fragmentRange ? { fragmentRange } : {}),
        drawingLayout: anchorScope.drawingLayout,
        frameBase: anchorFrameBase(),
        pageClip: pageContentClip(),
        cellBox: null,
        cellAnchorScope: null,
        measurer,
        sourceOrderOf,
      })
    );
  };
  const publishFramePictures = (
    index: number,
    fragment: ParagraphFragmentRecord,
    box: LayoutBox
  ) => {
    const source = prepared[index];
    if (source?.kind === 'paragraph' && source.paragraph.id === fragment.paragraphId)
      publishPictures(source.paragraph, fragment, box);
  };
  return { publishPictures, publishFramePictures };
}

// ECMA-376 Part 1 wp:wrapSquare (CT_WrapSquare, §20.4.2.17; ST_WrapText, §20.4.3.7)
// selects the wider passage for 'largest'. On an anchor-only line in legacy documents,
// column offsets (wp:positionH, CT_PosH, §20.4.2.10; ST_RelFromH, §20.4.3.4) start
// at that passage for paragraph-relative wp:positionV (CT_PosV, §20.4.2.11).
// Within the same paragraph only wp:wrapNone (CT_WrapNone, §20.4.2.15)
// follows the square. A wrapping picture must never displace itself.
function legacyPassageColumns(
  fragment: Pick<ParagraphFragmentRecord, 'box' | 'lines'>,
  id: string,
  column: LayoutBox,
  zones?: readonly ExclusionZone[]
) {
  if (!zones?.length || fragment.lines.length !== 1) return;
  const line = fragment.lines[0]!;
  if (line.spans.some((s) => s.text?.length)) return;
  let earlier = column.x;
  let own = column.x;
  for (const z of zones) {
    if (z.sourceKind || z.cellSpan || z.input.mode !== 'square' || z.input.textSide !== 'largest')
      continue;
    const same = z.anchorParagraphId === id;
    const top = Math.max(z.verticalBand.y, line.box.y);
    if (top >= line.box.y + line.box.height || top >= z.verticalBand.y + z.verticalBand.height)
      continue;
    if (!same && !(z.paragraphTop !== undefined && z.paragraphTop < fragment.box.y)) continue;
    const passage = availableTextIntervalsOnScanline(top, z.input)[0];
    if (!passage || passage.start <= column.x || passage.start >= column.x + column.width) continue;
    if (same) own = Math.max(own, passage.start);
    else earlier = Math.max(earlier, passage.start);
  }
  if (earlier === column.x && own === column.x) return;
  const at = (x: number) => ({ ...column, x, width: column.x + column.width - x });
  return { passageColumns: { wrapped: at(earlier), unwrapped: at(Math.max(earlier, own)) } };
}
