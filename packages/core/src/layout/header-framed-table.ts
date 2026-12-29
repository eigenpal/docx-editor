// A table in a text frame in a header, placed on the sheet.
//
// Paragraphs with the same `w:framePr` (CT_FramePr, ECMA-376 Part 1 §17.3.1.11) share one text
// frame. When every cell paragraph of a header table (`w:hdr`, CT_HdrFtr, §17.10.4) states the
// same frame, and the table has no `w:tblpPr` (CT_TblPPr, §17.4.57), the frame holds the table.
// The table then sits at the frame's place and takes no room in the header. Empty paragraphs
// right after the table that state the same frame belong to it too. The other paragraphs alone
// give the header its height, and body text wraps around the frame's box.
//
// This lane is narrow on purpose. It takes one such table, at a numeric place against the page
// or the margin (`w:hAnchor`, ST_HAnchor, §17.18.35; `w:vAnchor`, ST_VAnchor, §17.18.100), with
// a fixed width and text beside it (`w:wrap`, ST_Wrap, §17.18.104). Header text must end before
// the frame. Every other form keeps the flow it had.

import {
  WML_NAMESPACE_URI as W,
  type OoxmlElement,
  type OoxmlPart,
} from '../store/package/ooxml-tree.ts';
import { findNode } from '../store/package/ooxml-edit.ts';
import type { ExclusionZone } from './drawing-exclusion.ts';
import { framedTableAsFloat, tableTextFrame } from './framed-table-float.ts';
import { furnitureFrameZones } from './header-picture-frame.ts';
import { meetsOrdinaryContent } from './header-positioned-frames.ts';
import {
  placeFloatingStoryTables,
  splitFloatingStoryTables,
  type FloatingStoryTable,
  type StoryTableReads,
} from './hf-floating-tables.ts';
import type { HeaderFooterLayoutPageContext, HeaderFooterPageContext } from './hf-page-context.ts';
import { translateParagraphFragment, type ParagraphFrame } from './paragraph-frame.ts';
import type {
  BlockFragmentRecord,
  HeaderFooterStoryRecord,
  LayoutBox,
  ParagraphFragmentRecord,
  TableFragmentRecord,
} from './semantic-records.ts';
import { readTableStructure } from './semantic-table.ts';
import { frameOf } from './story-text-frames.ts';

type Flow = { readonly blocks: BlockFragmentRecord[]; readonly bottom: number };

/** Points by which a box may touch an edge it must not cross. */
const EDGE_SLACK = 0.1;
/** The room beside the frame that takes text in every compatibility mode. */
const CLEAR_PASSAGE_PT = 72;
/** Room this narrow takes no text in any compatibility mode. */
const NO_PASSAGE_PT = 18;
/** More framed paragraphs than this after the table keep the ordinary flow. */
const MAX_BLANKS = 16;

const MARKERS = new Set(['bookmarkStart', 'bookmarkEnd', 'proofErr']);
/** The parts that a framed table, its rows, and its cells may hold, markers aside. */
const TABLE_PARTS = new Set(['tblPr', 'tblGrid', 'tr']);
const ROW_PARTS = new Set(['tblPrEx', 'trPr', 'tc']);
const CELL_PARTS = new Set(['tcPr', 'p']);

type SheetFrame = ParagraphFrame & { readonly verticalAnchor: 'page' | 'margin' };

/** A header's framed table, with the paragraphs that share its frame and the ones that do not. */
export interface HeaderFramedTable {
  readonly source: readonly OoxmlElement[];
  readonly floating: FloatingStoryTable;
  readonly frame: SheetFrame;
  readonly blanks: readonly OoxmlElement[];
  readonly ordinary: readonly OoxmlElement[];
  /**
   * Whether the header takes this form. The layout without a page context decides it once, so
   * the header has one form, and one height, on every page.
   */
  admitted?: boolean;
}

/** A frame with a fixed width at a numeric place on the sheet, with text beside it. */
function sheetFrame(frame: ParagraphFrame | undefined): frame is SheetFrame {
  return (
    !!frame &&
    frame.verticalAnchor !== 'text' &&
    frame.xAlign === undefined &&
    frame.yAlign === undefined &&
    !frame.autoWidth &&
    (frame.wrap === 'around' || frame.wrap === 'auto')
  );
}

/** The elements of `node` named `wanted`, or undefined when it holds anything outside `parts`. */
function plainChildren(
  node: OoxmlElement,
  parts: ReadonlySet<string>,
  wanted: string
): OoxmlElement[] | undefined {
  const found: OoxmlElement[] = [];
  for (const child of node.children) {
    if (child.kind === 'textValue') continue;
    if (child.namespaceUri !== W) return undefined;
    if (child.localName === wanted) found.push(child);
    else if (!parts.has(child.localName) && !MARKERS.has(child.localName)) return undefined;
  }
  return found.length > 0 ? found : undefined;
}

/** Whether the table holds only plain rows, cells, and paragraphs, all in the `token` frame. */
function framesEveryParagraph(
  table: OoxmlElement,
  token: string,
  styles: StoryTableReads['styleCascade']
): boolean {
  for (const row of plainChildren(table, TABLE_PARTS, 'tr') ?? [undefined]) {
    for (const cell of (row && plainChildren(row, ROW_PARTS, 'tc')) ?? [undefined]) {
      for (const paragraph of (cell && plainChildren(cell, CELL_PARTS, 'p')) ?? [undefined])
        if (!paragraph || frameOf(paragraph, styles)?.token !== token) return false;
    }
  }
  return true;
}

/** The header's one framed table, or undefined when the header falls outside this lane. */
export function readHeaderFramedTable(
  part: OoxmlPart,
  blocks: readonly OoxmlElement[],
  reads: StoryTableReads
): HeaderFramedTable | undefined {
  if (part.root.namespaceUri !== W || part.root.localName !== 'hdr') return undefined;
  const index = blocks.findIndex((block) => block.kind === 'table');
  const table = blocks[index];
  if (!table) return undefined;
  const float = framedTableAsFloat(table);
  const frame = tableTextFrame(float);
  const styles = reads.styleCascade;
  if (float === table || !sheetFrame(frame) || !framesEveryParagraph(table, frame.token, styles))
    return undefined;
  const blanks: OoxmlElement[] = [];
  const ordinary: OoxmlElement[] = [];
  for (const [at, block] of blocks.entries()) {
    if (at === index) continue;
    // Another table, or a nested story, makes the group ambiguous.
    if (block.kind !== 'paragraph') return undefined;
    const own = frameOf(block, styles);
    if (own === undefined) ordinary.push(block);
    else if (own?.token === frame.token && at === index + blanks.length + 1) blanks.push(block);
    else return undefined;
  }
  if (blanks.length > MAX_BLANKS || index + blanks.length + 1 >= blocks.length) return undefined;
  // A content control around the frame keeps the flow its boundary is drawn on.
  const direct = new Set(part.root.children.map((child) => child.id));
  if (!direct.has(table.id) || blanks.some((blank) => !direct.has(blank.id))) return undefined;
  // A table style that positions the table is a position of its own.
  const own = readTableStructure(
    table,
    Math.max(1, reads.contentWidth),
    0,
    styles,
    reads.displayMode,
    reads.inputs?.revisionAuthorFilter,
    reads.inputs?.compatibilityMode
  );
  if (!own || own.float) return undefined;
  const floating = splitFloatingStoryTables([float], reads).floating[0];
  return floating && { source: blocks, floating, frame, blanks, ordinary };
}

/** Whether a frame paragraph shows nothing, so it only holds a place for the caret. */
function emptyParagraph(block: BlockFragmentRecord | undefined): block is ParagraphFragmentRecord {
  return (
    block?.kind === 'paragraph' &&
    !block.marker &&
    !block.borders?.length &&
    !block.bottomBorder &&
    !block.shadingBox &&
    block.lines.every(
      (line) => !line.drawings?.length && line.spans.every((span) => span.text.length === 0)
    )
  );
}

/** Whether header text clears the frame's band without a wrap: it starts and ends before it. */
function textClearsBand(blocks: readonly BlockFragmentRecord[], band: LayoutBox): boolean {
  if (meetsOrdinaryContent(band, blocks)) return false;
  for (const block of blocks) {
    if (block.kind !== 'paragraph') return false;
    for (const line of block.lines) {
      if (line.box.y >= band.y + band.height || line.box.y + line.box.height <= band.y) continue;
      const ink = [
        ...line.spans.filter((span) => span.text.trim()).map((span) => span.box),
        ...(line.drawings ?? []).map((drawing) => drawing.paintBounds),
      ];
      if (!ink.length) continue;
      if (block.alignment === 'center' || block.alignment === 'right') return false;
      if (ink.some((box) => box.x + box.width > band.x)) return false;
    }
  }
  return true;
}

/** Whether text beside the band has the same room in every compatibility mode. */
function clearPassages(band: LayoutBox, contentWidth: number): boolean {
  const right = contentWidth - band.x - band.width;
  return band.x >= CLEAR_PASSAGE_PT && (right <= NO_PASSAGE_PT || right >= CLEAR_PASSAGE_PT);
}

/** The height of the frame's box around content of this height (`w:hRule`, §17.18.37). */
const frameHeight = (frame: ParagraphFrame, content: number): number =>
  frame.heightRule === 'exact' ? frame.height! : Math.max(frame.height ?? 0, content);

/**
 * Lay out a header with its framed table on the sheet. Null when the header falls outside this
 * lane, so the caller keeps the flow it had.
 */
export function placeHeaderFramedTable(
  framed: HeaderFramedTable | undefined,
  geometry: HeaderFooterPageContext | undefined,
  page: HeaderFooterLayoutPageContext | undefined,
  layout: {
    readonly contentWidth: number;
    readonly story: (source: readonly OoxmlElement[]) => Flow;
    readonly frame: (paragraphs: readonly OoxmlElement[], width: number) => Flow;
    readonly table: Parameters<typeof placeFloatingStoryTables>[5];
    /** Whether the story, as laid out so far, anchors a drawing. */
    readonly anchorsDrawings: () => boolean;
    /** Lay the story out without a page context, which sets {@link HeaderFramedTable.admitted}. */
    readonly decide: () => void;
  }
): Flow | null {
  if (!framed) return null;
  if (page && framed.admitted === undefined) layout.decide();
  if (page && !framed.admitted) return null;
  const placed = place(framed, geometry, page?.storyTop, layout, !page);
  if (!page) framed.admitted = placed !== null;
  return placed;
}

function place(
  { source, floating, frame, blanks, ordinary }: HeaderFramedTable,
  geometry: HeaderFooterPageContext | undefined,
  pageStoryTop: number | undefined,
  layout: Parameters<typeof placeHeaderFramedTable>[3],
  deciding: boolean
): Flow | null {
  const storyTop = pageStoryTop ?? geometry?.storyDistance;
  if (!geometry || storyTop === undefined) return null;
  const { pageWidth, pageHeight, marginLeft, marginTop } = geometry;
  const { contentWidth } = layout;
  const x = frame.horizontalAnchor === 'page' ? frame.x - marginLeft : frame.x;
  // A negative top margin holds the body in place, so a margin offset has no measured origin.
  if (deciding && frame.verticalAnchor === 'margin' && marginTop < 0) return null;
  if (deciding && (x < -marginLeft || x + frame.width > pageWidth - marginLeft + EDGE_SLACK))
    return null;
  const flow = layout.story(ordinary);
  if (deciding && layout.anchorsDrawings()) return null;
  // The frame stops at the page top: a negative offset past it has no effect.
  const { tables } = placeFloatingStoryTables(
    flow.blocks,
    flow.bottom,
    [floating],
    { ...geometry, contentWidth, storyTop },
    false,
    layout.table
  );
  const table = tables[0];
  if (tables.length !== 1 || table?.kind !== 'table') return null;
  const held = layout.frame(blanks, frame.width);
  const top = table.box.y;
  const tableBottom = top + table.box.height;
  const height = frameHeight(frame, tableBottom + held.bottom - top);
  if (deciding) {
    if (
      layout.anchorsDrawings() ||
      held.blocks.length !== blanks.length ||
      !held.blocks.every(emptyParagraph) ||
      table.box.x < x - EDGE_SLACK ||
      table.box.x + table.box.width > x + frame.width + EDGE_SLACK ||
      tableBottom > top + height + EDGE_SLACK ||
      top + height > pageHeight - storyTop + EDGE_SLACK
    )
      return null;
    const band = {
      x: x - frame.hSpace,
      y: top - frame.vSpace,
      width: frame.width + 2 * frame.hSpace,
      height: height + 2 * frame.vSpace,
    };
    const bodyTop = Math.max(Math.abs(marginTop) - storyTop, flow.bottom);
    const bandBottom = band.y + band.height;
    const meetsLines = band.y < flow.bottom && bandBottom > 0;
    if ((meetsLines || bandBottom > bodyTop) && !clearPassages(band, contentWidth)) return null;
    if (meetsLines && !textClearsBand(flow.blocks, band)) return null;
  }
  const order = new Map(source.map((block, index) => [block.id, index]));
  const indexOf = (block: BlockFragmentRecord) =>
    order.get(block.kind === 'paragraph' ? block.paragraphId : block.tableId) ?? 0;
  const blocks: BlockFragmentRecord[] = [...flow.blocks, table];
  for (const block of held.blocks)
    if (block.kind === 'paragraph')
      blocks.push({ ...translateParagraphFragment(block, x, tableBottom), outOfFlow: true });
  return {
    blocks: blocks.sort((a, b) => indexOf(a) - indexOf(b)),
    bottom: flow.bottom,
  };
}

/**
 * The body zone of a table that a header's text frame placed, in the coordinates of
 * `contentBox`. A table without such a frame, or outside the content box, gives none.
 */
export function furnitureFramedTableZones(
  story: HeaderFooterStoryRecord,
  table: TableFragmentRecord,
  contentBox: LayoutBox
): readonly ExclusionZone[] {
  const node =
    story.part?.root.localName === 'hdr' ? findNode(story.part, table.tableId) : undefined;
  const frame = node?.kind === 'table' ? tableTextFrame(framedTableAsFloat(node)) : undefined;
  if (!sheetFrame(frame)) return [];
  let bottom = table.box.y + table.box.height;
  const at = story.fragments.indexOf(table);
  for (const block of story.fragments.slice(at + 1)) {
    if (block.kind !== 'paragraph' || !block.outOfFlow) break;
    bottom = Math.max(bottom, block.box.y + block.box.height);
  }
  return furnitureFrameZones(
    frame,
    {
      x: frame.horizontalAnchor === 'page' ? frame.x - story.box.x : frame.x,
      y: table.box.y,
      width: frame.width,
      height: frameHeight(frame, bottom - table.box.y),
    },
    table.tableId,
    story,
    contentBox
  );
}
