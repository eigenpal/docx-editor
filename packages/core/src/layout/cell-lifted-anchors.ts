// A top-and-bottom object that a negative offset lifts above its own paragraph in a table cell.
//
// The object (`wp:wrapTopAndBottom`, CT_WrapTopBottom, ECMA-376 Part 1, 20.4.2.20) is
// positioned from its paragraph (`wp:positionV`, 20.4.2.11) with a negative `wp:posOffset`
// (20.4.2.12), so its band can cross the lines of earlier paragraphs in the same cell
// (`w:tc`, 17.4.65). Those lines move below the band, as they do in the body. The object keeps
// the place its paragraph gave it before the move: its paragraph lays out again below the moved
// lines, with its anchor origin left where it was, so the band does not chase it.

import type { OoxmlElement } from '@docx-editor.dev/core/store';
import type { CellParagraphRestart } from './cell-float-tables.ts';
import { anchoredDrawingAtomsInParagraph } from './drawing-atom-walk.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import { emuToPointsSafe, type InlineDrawingLayoutContext } from './drawing-layout.ts';
import type { BlockFragmentRecord, LayoutBox } from './semantic-records.ts';
import type { TableFlowDeps } from './table-flow-deps.ts';

const TOUCH = 0.01;
/** How close the anchor's first line must sit to the band's foot to be the line it pushed. */
const PUSHED_LINE_MATCH_PT = 0.5;

/** The vertical band of a lifted object, in the flow's coordinates. */
interface LiftedBand {
  readonly top: number;
  readonly bottom: number;
}

const pt = (emu: number): number => emuToPointsSafe(emu) ?? 0;

/**
 * The band of a lifted top-and-bottom object of `paragraph`, placed at `fragment`, when that
 * band pushed the paragraph's first line. The band stops at the cell's top, `flowTop`.
 */
function liftedBand(
  paragraph: OoxmlElement,
  fragment: BlockFragmentRecord,
  flowTop: number,
  context: InlineDrawingLayoutContext | undefined
): LiftedBand | undefined {
  const first = fragment.kind === 'paragraph' ? fragment.lines[0] : undefined;
  if (!context || !first) return undefined;
  for (const { projection } of anchoredDrawingAtomsInParagraph(paragraph, context)) {
    const vertical = projection.position?.vertical;
    const offset = vertical?.offsetEmu ?? 0;
    if (projection.wrap !== 'topAndBottom' || vertical?.relativeFrom !== 'paragraph') continue;
    if (vertical.align !== null || offset >= 0) continue;
    const distances = projection.wrapGeometry?.distancesEmu;
    const above = pt(distances?.top ?? 0) + pt(projection.effectExtentEmu.top);
    const height =
      above +
      pt(projection.extentEmu.cy) +
      pt(projection.effectExtentEmu.bottom) +
      pt(distances?.bottom ?? 0);
    const top = Math.max(flowTop, fragment.box.y + pt(offset) - above);
    if (Math.abs(first.box.y - (top + height)) > PUSHED_LINE_MATCH_PT) continue;
    return { top, bottom: top + height };
  }
  return undefined;
}

/** A full-width band that the earlier paragraphs of the cell move below. */
function liftedBandZone(band: LiftedBand, left: number, right: number, id: string): ExclusionZone {
  const box: LayoutBox = {
    x: left,
    y: band.top,
    width: right - left,
    height: band.bottom - band.top,
  };
  const none = { top: 0, right: 0, bottom: 0, left: 0 };
  const zone: ExclusionZone = {
    drawingNodeId: `lifted:${id}`,
    // Not a paragraph of the document, so the zone reaches the paragraphs before the anchor.
    anchorParagraphId: `lifted:${id}`,
    anchorModelStart: 0,
    pageFramedBand: true,
    sourceOrder: -1,
    paintLayer: 'inFront',
    relativeHeight: 0,
    allowOverlap: true,
    columnIndex: 0,
    y: band.top,
    verticalBand: box,
    input: {
      mode: 'topAndBottom',
      contentBounds: box,
      polygon: null,
      clipPolygon: null,
      wrapDistances: none,
      effectInsets: none,
      textSide: 'bothSides',
      contentLeft: left,
      contentRight: right,
    },
  };
  return Object.freeze(zone);
}

/** The top that the anchored objects of a placed paragraph `box` follow. */
export function anchorParagraphBox(fragment: {
  readonly box: LayoutBox;
  readonly anchorDisplacement?: number;
}): LayoutBox {
  const displacement = fragment.anchorDisplacement ?? 0;
  return displacement ? { ...fragment.box, y: fragment.box.y - displacement } : fragment.box;
}

/** How a cell paragraph lays out again around a lifted band. */
export interface LiftedPlacement {
  /** The band the earlier paragraphs move below. */
  readonly zone?: ExclusionZone;
  /** How far the anchor paragraph moved down; its anchors keep their first origin. */
  readonly anchorDisplacement?: number;
}

/** `deps` with the lifted band among the zones a cell paragraph breaks around. */
export function withLiftedPlacement(deps: TableFlowDeps, lift?: LiftedPlacement): TableFlowDeps {
  const zone = lift?.zone;
  if (!zone) return deps;
  const pageZones = deps.pageExclusionZones;
  return { ...deps, pageExclusionZones: () => [...(pageZones?.() ?? []), zone] };
}

interface PlacedCellParagraph {
  readonly fragment: BlockFragmentRecord | null;
  readonly bottom: number;
  readonly spaceAfter: number;
  readonly complete: boolean;
  readonly fitted: boolean;
}

/**
 * Lay the fresh paragraphs before an anchor paragraph out again below the band of its lifted
 * top-and-bottom object, then the anchor paragraph after them. Undefined when the band crosses
 * none of them, or when any of them no longer fits whole.
 */
export function relayBelowLiftedBand<Placed extends PlacedCellParagraph>(input: {
  readonly blocks: readonly OoxmlElement[];
  readonly blockIndex: number;
  /** Where the anchor paragraph was placed, and what it placed there. */
  readonly at: number;
  readonly placed: Placed;
  readonly flowTop: number;
  readonly left: number;
  readonly right: number;
  readonly restarts: readonly CellParagraphRestart[];
  readonly fragments: readonly BlockFragmentRecord[];
  readonly context: InlineDrawingLayoutContext | undefined;
  readonly place: (
    index: number,
    at: number,
    spaceAfter: number,
    afterTable: boolean,
    placedCount: number,
    lift: LiftedPlacement
  ) => Placed;
}):
  | {
      readonly fragmentIndex: number;
      readonly fragments: BlockFragmentRecord[];
      readonly anchor: Placed;
    }
  | undefined {
  const { blocks, blockIndex, placed, fragments } = input;
  const anchor = blocks[blockIndex]!;
  if (!placed.complete || !placed.fragment) return undefined;
  const band = liftedBand(anchor, placed.fragment, input.flowTop, input.context);
  if (!band) return undefined;
  const restart = input.restarts.find((candidate) => {
    const box = fragments[candidate.fragmentIndex]?.box;
    return (
      box !== undefined && box.y + box.height > band.top + TOUCH && box.y < band.bottom - TOUCH
    );
  });
  if (!restart) return undefined;
  const zone = liftedBandZone(band, input.left, input.right, anchor.id);
  const relaid: BlockFragmentRecord[] = [];
  let at = restart.top;
  let spaceAfter = restart.previousSpaceAfter;
  let afterTable = restart.afterTable;
  for (let index = restart.blockIndex; index < blockIndex; index++) {
    if (blocks[index]!.kind !== 'paragraph') return undefined;
    const again = input.place(
      index,
      at,
      spaceAfter,
      afterTable,
      restart.fragmentIndex + relaid.length,
      {
        zone,
      }
    );
    if (!again.fitted || !again.fragment || !again.complete) return undefined;
    relaid.push(again.fragment);
    at = again.bottom;
    spaceAfter = again.spaceAfter;
    afterTable = false;
  }
  const moved = input.place(
    blockIndex,
    at,
    spaceAfter,
    afterTable,
    restart.fragmentIndex + relaid.length,
    {
      anchorDisplacement: at - input.at,
    }
  );
  if (!moved.fitted || !moved.fragment || !moved.complete) return undefined;
  relaid.push(moved.fragment);
  return { fragmentIndex: restart.fragmentIndex, fragments: relaid, anchor: moved };
}
