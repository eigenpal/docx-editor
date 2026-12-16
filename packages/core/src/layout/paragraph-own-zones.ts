import type { OoxmlNode } from '../store/package/ooxml-tree.ts';
import {
  synthesizeParagraphTopAndBottomZones,
  synthesizeParagraphWrapExclusionZones,
  type ExclusionZone,
} from './drawing-exclusion.ts';
import type { InlineDrawingLayoutContext } from './drawing-layout.ts';
import type { ParagraphFlowOptions } from './paragraph-flow-options.ts';
import { DEFAULT_REVISION_DISPLAY_MODE } from './revision-projection.ts';

const EMPTY: readonly ExclusionZone[] = Object.freeze([]);

/**
 * ECMA-376 Part 1, wp:anchor (CT_Anchor, §20.4.2.3), wp:wrapTopAndBottom
 * (CT_WrapTopBottom, §20.4.2.20). While breaking one paragraph, only a new or
 * moved anchor line changes its bands. A story can also place its side wraps
 * differently on its first line. Inherited page zones still depend on the text
 * range and stay outside this cache.
 */
export function createParagraphOwnZones({
  paragraph,
  paragraphId,
  drawingLayout,
  flow,
  contentLeft,
  contentRight,
  wrapAnchorStarts,
  topAndBottomAnchorStarts,
  anchorLineStartByOffset,
}: {
  paragraph: OoxmlNode;
  paragraphId: string;
  drawingLayout: InlineDrawingLayoutContext;
  flow: ParagraphFlowOptions;
  contentLeft: number;
  contentRight: number;
  wrapAnchorStarts: ReadonlySet<number>;
  topAndBottomAnchorStarts: ReadonlySet<number>;
  anchorLineStartByOffset: ReadonlyMap<number, number>;
}) {
  const anchorLineTopByModelStart = new Map<number, number>();
  for (const start of wrapAnchorStarts) {
    const lineStart = anchorLineStartByOffset.get(start);
    if (lineStart !== undefined) anchorLineTopByModelStart.set(start, lineStart);
  }
  // A paragraph-framed band can cross lines before its anchor.
  for (const start of flow.ownBandsFromFirstLine ?? [])
    if (topAndBottomAnchorStarts.has(start)) anchorLineTopByModelStart.set(start, 0);

  const common = {
    paragraph,
    paragraphId,
    drawingLayout,
    contentLeft,
    contentRight,
    anchorLineTopByModelStart,
    anchorCellBox: flow.anchorCellBox,
    cellAnchorScope: flow.cellAnchorScope,
    ...(flow.layoutTextboxStory ? { layoutTextboxStory: flow.layoutTextboxStory } : {}),
    displayMode: flow.displayMode ?? DEFAULT_REVISION_DISPLAY_MODE,
    ...(flow.revisionAuthorFilter ? { revisionAuthorFilter: flow.revisionAuthorFilter } : {}),
  };
  let bands: readonly ExclusionZone[] | undefined;
  let combined: readonly ExclusionZone[] | undefined;
  let wasFirstLine: boolean | undefined;
  function record(start: number, top: number): void {
    if (!topAndBottomAnchorStarts.has(start) || anchorLineTopByModelStart.get(start) === top)
      return;
    anchorLineTopByModelStart.set(start, top);
    bands = combined = undefined;
  }
  // Move the line before placing any text beside floats at its old height.
  function openLine(lineStart: number, top: number): void {
    for (const start of topAndBottomAnchorStarts)
      if (anchorLineStartByOffset.get(start) === lineStart && !anchorLineTopByModelStart.has(start))
        record(start, top);
  }
  function topAndBottom(): readonly ExclusionZone[] {
    if (!anchorLineTopByModelStart.size || !topAndBottomAnchorStarts.size) return EMPTY;
    return (bands ??= synthesizeParagraphTopAndBottomZones({
      ...common,
      // A paragraph-relative vertical position includes the spacing before.
      paragraphStartY:
        (flow.anchorParagraphStartY ?? flow.paragraphStartY ?? 0) -
        (flow.paragraphSpaceBefore ?? 0),
      ...(flow.anchorFrameBase ? { frameBase: flow.anchorFrameBase } : {}),
    }));
  }
  function forLine(firstLine: boolean): readonly ExclusionZone[] {
    if (flow.cellAnchorScope?.anchorsWrapText === false || !anchorLineTopByModelStart.size)
      return EMPTY;
    if (!wrapAnchorStarts.size || flow.anchorCellBox == null) return topAndBottom();
    if (combined && (!flow.storyOwnAnchor || wasFirstLine === firstLine)) return combined;
    const side = synthesizeParagraphWrapExclusionZones({
      ...common,
      anchorCellBox: flow.anchorCellBox,
      paragraphStartY: flow.paragraphStartY ?? 0,
      storyOwn: flow.storyOwnAnchor && { ...flow.storyOwnAnchor, firstLine },
    });
    wasFirstLine = firstLine;
    const own = topAndBottom();
    combined = !side.length ? own : !own.length ? side : Object.freeze([...side, ...own]);
    return combined;
  }
  return { record, openLine, topAndBottom, forLine };
}
