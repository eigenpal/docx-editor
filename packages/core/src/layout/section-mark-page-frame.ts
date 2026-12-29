// The empty section mark that anchors a page-positioned text frame, before a continuous section.

import {
  hasCompatibilityRule,
  sectionMarkAfterPageFrameCollapses,
} from './compatibility/compatibility-rules.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import { paragraphMarkHidden } from './hidden-paragraph-mark.ts';
import { anchorsFrames } from './paragraph-frame.ts';
import { isBareSectionMark } from './section-mark-break.ts';
import type { PreparedBlock } from './section-prepass-types.ts';

type PreparedParagraph = Extract<PreparedBlock, { kind: 'paragraph' }>;

/** The section facts that the rules read. */
interface SectionMarkFrameOptions {
  readonly compatibilityMode?: number;
  /** The next section continues on this sheet, so its empty closing mark can take no room. */
  readonly sectionMarkCollapses?: boolean;
  /** Host blocks after the section's own last block. */
  readonly trailingHostFloats?: number;
  readonly listItems?: { get(paragraphId: string): unknown };
}

/** Wrapping that lets text use the lines beside a frame (`w:wrap`, ST_Wrap, §17.18.104). */
const WRAPS_BESIDE: ReadonlySet<string> = new Set(['auto', 'around', 'tight', 'through']);

/**
 * How an empty section mark (`w:sectPr`, CT_SectPr, ECMA-376 Part 1 §17.6.18) treats its own
 * text frame (`w:framePr`, CT_FramePr, §17.3.1.11) with `w:vAnchor="page"`, before a section of
 * `w:type` `continuous` (CT_SectType, §17.6.22). The frame has a fixed place on the page, so the
 * mark does not decide where it goes. The standard does not state the room the mark takes:
 *
 * - Mode 15 and later: a mark that starts above the frame keeps its line there, also when the
 *   bottom of that line reaches into the frame. It does not move below the frame, where it
 *   would add its height a second time.
 * - Mode 14: the mark takes no room, as before a continuous section without a frame.
 *
 * The frame stays an obstacle for all other text. The next section wraps around it, so its
 * first line starts below a frame that leaves no passage. One frame directly before the mark
 * qualifies. Text and margin anchors, a mark after several different frames, `none` and
 * `notBeside` wrapping, drop caps, hidden and numbered marks, and all other modes, also an
 * unspecified one, keep the ordinary behavior.
 */
export function sectionMarkFrameRules(
  blocks: readonly PreparedBlock[],
  options: SectionMarkFrameOptions,
  pageZones: () => readonly ExclusionZone[],
  breaksBeforeAt: (at: number, mark: PreparedParagraph) => boolean
) {
  const { compatibilityMode, sectionMarkCollapses } = options;
  const collapses = sectionMarkAfterPageFrameCollapses(compatibilityMode);
  const applies =
    sectionMarkCollapses === true &&
    (collapses || hasCompatibilityRule(compatibilityMode, 'sectionMarkIgnoresOwnPageFrame'));

  /** The group id of the one page-anchored frame that the empty mark at `at` anchors. */
  const ownFrameAt = (at: number): string | undefined => {
    if (!applies || at !== blocks.length - 1 - (options.trailingHostFloats ?? 0)) return undefined;
    const mark = blocks[at];
    const last = blocks[at - 1];
    if (mark?.kind !== 'paragraph' || mark.frame || last?.kind !== 'paragraph') return undefined;
    const frame = last.frame;
    if (
      !frame ||
      frame.verticalAnchor !== 'page' ||
      frame.dropCapLines !== undefined ||
      frame.dropCap !== undefined ||
      !WRAPS_BESIDE.has(frame.wrap) ||
      (options.listItems?.get(mark.paragraph.id) ?? mark.listItem) !== undefined ||
      !isBareSectionMark(mark.paragraph) ||
      paragraphMarkHidden(mark.paragraph) ||
      breaksBeforeAt(at, mark)
    )
      return undefined;
    // Adjacent paragraphs with equal properties are one frame, named after the first of them.
    let first = last;
    for (let index = at - 2; index >= 0; index -= 1) {
      const block = blocks[index]!;
      if (block.kind !== 'paragraph' || !block.frame) break;
      if (block.frame.token !== frame.token) return undefined;
      first = block;
    }
    return first.paragraph.id;
  };

  return {
    /**
     * The page's exclusions for a line of the paragraph at `at` whose top is `top`, without the
     * mark's own frame when that frame starts below `top`.
     */
    zones: (at: number, top: number): readonly ExclusionZone[] => {
      const zones = pageZones();
      if (!applies || zones.length === 0) return zones;
      const own = ownFrameAt(at);
      if (own === undefined) return zones;
      const kept = zones.filter(
        (zone) =>
          zone.sourceKind !== 'frame' ||
          zone.drawingNodeId !== `frame:${own}` ||
          zone.verticalBand.y <= top
      );
      return kept.length === zones.length ? zones : kept;
    },
    /** Whether a mark keeps its line: its section's only block, or the anchor of its frames. */
    keepsLine: (at: number): boolean =>
      at === 0 || (anchorsFrames(blocks[at - 1]) && !(collapses && ownFrameAt(at) !== undefined)),
  };
}
