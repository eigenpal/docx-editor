// Anchor framing for a paragraph fragment's anchors. Extracted from the story loop in
// semantic-layout so that file stays inside its line budget.

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import {
  publishAnchoredDrawingsForParagraph,
  type AnchoredDrawingRecord,
} from './drawing-layout.ts';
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
    fragmentRange?: { start: number; end: number }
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
