/*
Copyright (c) 2026 Eigenpal, Inc. All rights reserved.
Licensed under the EigenPal Pro Evaluation License 1.0 — see packages/docx-to-pdf/LICENSE.md.
Production use requires a commercial agreement: licensing@eigenpal.com
*/
import { collectPageChangeBars } from '@docx-editor.dev/core/output';
import { ownedFillGapAfter } from './owned-gap.ts';
import { composeJoinedPairs, composeSoundMarks } from './sound-mark-text.ts';
import { DEFAULT_REVISION_MARKUP, type ResolvedRevisionMarkup } from '@docx-editor.dev/core/editor';
import {
  indexRowRevisions,
  markupBackground,
  markupColor,
  spanMarkup,
  type RowRevision,
} from './revision-markup.ts';
import { PDFDocument, type PDFPage } from 'pdf-lib';
import type {
  ExportSemanticLayout,
  FontBackedExportCapabilities,
} from '@docx-editor.dev/core/export';
import {
  forEachSemanticSpan,
  forEachSemanticStory,
  forEachSemanticDrawing,
  runBorderStrokesForLine,
  spacedTableFrameBorders,
  tableSpacingShadingRegions,
  regionCutClipBox,
  type BlockFragmentRecord,
  type SemanticSpanVisit,
  type SemanticDrawingVisit,
  type TableCellFragmentRecord,
} from '@docx-editor.dev/core/layout';
import {
  color,
  compressPage,
  pageCompressionConcurrency,
  flateStream,
  number as n,
  pageHeight,
  unicodeHex,
  Work,
  Commands,
  rect,
  widenToGridEdge,
  onDeviceGrid,
} from './context.ts';
import { cellDiagonalCommands } from './table-cell-diagonals.ts';
import { FAITHFUL_RULES, rule, strokeRule } from './border-rule.ts';
import { TextWriter } from './text.ts';
import { comments, destinations, linkAnnotation } from './annotations.ts';
import {
  markerLogicalText,
  markerMarkBox,
  markerPiece,
  markerRevisions,
  markerSideRevisions,
} from './marker-markup.ts';
import { cellLabelGap } from './paragraph-grid-origin.ts';
import { separatorGlyph } from './separator-glyph.ts';
import * as pane from './markup-pane.ts';
import { ImageWriter } from './images.ts';
import { paintEquation } from './equations.ts';
import { HIGHLIGHTS } from './highlight-colors.ts';
import { groupMemberStoryOf, openMemberClip } from './group-text.ts';

/**
 * Span text for the PDF text layer, as drawn: an optional hyphen element extracts `-` only
 * where its line breaks, and a literal U+00AD in the run text always extracts `-`.
 */
function extractedText(span: SemanticSpanVisit['span']): string {
  if (span.optionalHyphenBreak) return '-';
  const element = span.projected === true && span.range.end - span.range.start === 1;
  return element || !span.text.includes('\u00ad') ? span.text : span.text.replaceAll('\u00ad', '-');
}

/** Tabs use their painted spaces or leaders directly. Breaks have no glyph. */
function spanLogicalText(visit: SemanticSpanVisit): string {
  return (visit.span.equation?.fallbackText ?? extractedText(visit.span)).replace(
    /[\t\n\r\f]/g,
    ''
  );
}

/**
 * Layout keeps vertical cell text in an upright plane as wide as the cell is tall.
 * In PDF coordinates, the origin of that plane moves to the top right for downward
 * text and to the bottom left for upward text. The page height reverses the y axis.
 */
function rotatedCellMatrix(
  record: TableCellFragmentRecord,
  x: number,
  y: number,
  height: number
): string {
  const cell = record.box;
  const left = x + cell.x;
  const top = y + cell.y;
  // w:textDirection (CT_TextDirection, ECMA-376 Part 1 §17.4.72,
  // ST_TextDirection §17.18.93). A clockwise turn starts at the top right.
  if (record.textDirection === 'tbRl')
    return `0 -1 1 0 ${n(left + cell.width + top - height)} ${n(height - top + left)} cm`;
  return `0 1 -1 0 ${n(left - top + height)} ${n(height - top - cell.height - left)} cm`;
}

/**
 * A floating w:tbl (CT_Tbl, ECMA-376 Part 1 §17.4.37) has its own text flow
 * under w:tblpPr (CT_TblPPr, §17.4.57). A w:framePr (CT_FramePr,
 * §17.3.1.11) can group paragraphs and tables. Keep these groups together
 * after the page's main text. A w:dropCap (ST_DropCap, §17.18.20)
 * stays with its opening text.
 */
function* pageTextOrder(
  lines: Iterable<SemanticSpanVisit[]>,
  positioned: ReadonlySet<BlockFragmentRecord>
): IterableIterator<SemanticSpanVisit[]> {
  let pending: SemanticSpanVisit[][] | undefined;
  for (const group of lines) {
    const first = group[0]!;
    if (first.story === 'body' && positioned.has(first.paragraph)) {
      (pending ??= []).push(group);
      continue;
    }
    // An inline text box has its own buffer. Its host still belongs to the body.
    if (pending && first.rootStory !== 'body') {
      yield* pending;
      pending = undefined;
    }
    yield group;
  }
  if (pending) yield* pending;
}

function decorations(
  blocks: readonly BlockFragmentRecord[],
  x: number,
  y: number,
  page: PDFPage,
  work: Work,
  pageIndex: number,
  markup?: ResolvedRevisionMarkup,
  authorSlots?: ReadonlyMap<string, number>
): string[] {
  const out: string[] = [];
  for (const block of blocks) {
    work.tick();
    if (block.kind === 'paragraph') {
      if (block.shading && block.shadingBox)
        out.push(
          `${color(block.shading)} rg ${rect(block.shadingBox, x, y, pageHeight(page), 'fill')} f`
        );
      for (const border of block.borders ??
        (block.bottomBorder ? [{ ...block.bottomBorder, side: 'bottom' }] : [])) {
        const style = border.edge.val;
        if (border.edge.shadow)
          work.report('border-shadow', 'Paragraph border shadow is not encoded', pageIndex);
        if (!FAITHFUL_RULES.has(style))
          work.report(
            'paragraph-border-style',
            `Unsupported paragraph border: ${style}`,
            pageIndex
          );
        // A bottom rule ends on the bottom of the paragraph's border box and a right rule on
        // its right; every other rule starts on its edge (§17.3.1.24 pBdr, CT_PBdr). A bar
        // rule is a mark beside the text, not an edge of the shading, so it keeps the grid.
        const anchor =
          border.side === 'bar'
            ? undefined
            : border.side === 'bottom' || border.side === 'right'
              ? 'end'
              : 'start';
        out.push(rule(border.box, border.edge.color, style, x, y, pageHeight(page), anchor));
      }
    } else {
      // The table's own fill shows in the cell-spacing gaps: each band less its cells. On the
      // paint grid like the cell fills below, so a shaded cell meets the gap with no seam.
      for (const { fill, box, holes } of tableSpacingShadingRegions(block)) {
        const paths = [box, ...holes].map((r) => rect(r, x, y, pageHeight(page), 'fill'));
        out.push(`${color(fill)} rg ${paths.join(' ')} f*`);
      }
      // A spaced table's frame: its outer borders around the fragment, over the gap fill.
      for (const stroke of spacedTableFrameBorders(block)?.strokes ?? [])
        out.push(strokeRule(stroke, x + block.box.x, y + block.box.y, pageHeight(page), block.box));
      // Complete the backgrounds before drawing shared borders. Later cells and
      // nested paragraph shading must not erase an earlier cell's owned edge.
      for (const row of block.rows)
        for (const cell of row.cells) {
          if (cell.paintInert || cell.vMergeContinue) continue;
          if (cell.shading)
            out.push(
              `${color(cell.shading)} rg ${rect(cell.box, x, y, pageHeight(page), 'fill')} f`
            );
          if (markup && cell.revisionShading) {
            const shade = markup.cells[cell.revisionShading];
            // The default colors of inserted and deleted rows and cells are not printed: the
            // text marks show those changes. Another color the caller sets is printed.
            const printed =
              (cell.revisionShading !== 'inserted' && cell.revisionShading !== 'deleted') ||
              shade !== DEFAULT_REVISION_MARKUP.cells[cell.revisionShading];
            if (shade !== 'none' && printed)
              out.push(
                `${color(markupColor(shade, authorSlots?.get(cell.revisionShadingAuthor ?? '') ?? 0))} rg ${rect(cell.box, x, y, pageHeight(page), 'fill')} f`
              );
          }
          const inner = decorations(cell.blocks, x, y, page, work, pageIndex, markup, authorSlots);
          if (cell.textDirection && inner.length)
            out.push('q', rotatedCellMatrix(cell, x, y, pageHeight(page)), ...inner, 'Q');
          else out.push(...inner);
        }
      for (const row of block.rows)
        for (const cell of row.cells) {
          if (cell.paintInert || cell.vMergeContinue) continue;
          out.push(...cellDiagonalCommands(cell, x, y, pageHeight(page)));
          for (const stroke of cell.borders?.strokes ?? [])
            out.push(
              strokeRule(stroke, x + cell.box.x, y + cell.box.y, pageHeight(page), cell.box)
            );
          const publishedSides = new Set(
            (cell.borders?.strokes ?? []).map((stroke) => stroke.side)
          );
          for (const side of ['top', 'right', 'bottom', 'left'] as const) {
            const edge = cell.borders?.[side];
            if (!edge || publishedSides.has(side)) continue;
            const b = cell.box,
              width = edge.widthPt;
            const box = {
              x: b.x + (side === 'right' ? b.width - width : 0),
              y: b.y + (side === 'bottom' ? b.height - width : 0),
              width: side === 'left' || side === 'right' ? width : b.width,
              height: side === 'top' || side === 'bottom' ? width : b.height,
            };
            // These bands lie inside the cell (§17.4.66 tcBorders, CT_TcBorders): a bottom or
            // right band ends on its edge, where the cell shading ends (§17.4.32 shd, CT_Shd).
            const anchor = side === 'bottom' || side === 'right' ? 'end' : 'start';
            out.push(rule(box, edge.color, edge.style, x, y, pageHeight(page), anchor));
          }
        }
    }
  }
  return out;
}

export async function paint(
  doc: PDFDocument,
  session: FontBackedExportCapabilities,
  layout: ExportSemanticLayout,
  work: Work,
  includeComments: boolean
): Promise<void> {
  // The page box goes on the same 0.24pt device grid that painting uses. A4 is
  // authored as 11906 x 16838 twips, which is 595.30 x 841.90pt, and the page box is
  // 595.20 x 841.92 — 2480 and 3508 units. Twenty-three expected PDFs agree, Letter
  // included, where the authored size is already on the grid and nothing moves. Leaving the
  // exact size in shifts every top-down position by the height's own remainder.
  // Without viewer preferences, revision marks follow the defaults: one color per author.
  const revisionMarkup = layout.revisionMarkup ?? DEFAULT_REVISION_MARKUP;
  const pages = layout.pages.map((p) => {
    if (p.box.width <= 0 || p.box.height <= 0 || p.box.width > 14400 || p.box.height > 14400)
      throw new RangeError('Invalid PDF page dimensions');
    return doc.addPage([onDeviceGrid(p.box.width), onDeviceGrid(p.box.height)]);
  });
  for (const artifact of layout.reviewArtifacts) {
    if (
      layout.displayMode === 'all-markup' &&
      artifact.kind === 'tracked-change' &&
      !['insert', 'delete', 'replace', 'moveFrom', 'moveTo', 'format'].includes(artifact.change) &&
      // Tracked rows and cells paint in every All Markup export.
      !(
        artifact.change === 'structural' &&
        artifact.structuralChanges?.length &&
        artifact.structuralChanges.every((kind) =>
          ['rowInsert', 'rowDelete', 'cellInsert', 'cellDelete', 'cellMerge'].includes(kind)
        )
      )
    )
      work.report('review-presentation', `Unsupported revision presentation: ${artifact.change}`);
  }
  // Only revision marks and change bars need author colors for w:ins and
  // w:del (CT_RunTrackChange, ECMA-376 Part 1 §17.13.5.18 and §17.13.5.14).
  const collectAuthors =
    layout.displayMode === 'all-markup' || layout.reviewDisplayMode === 'simple-markup';
  const authorSlots = new Map<string, number>(
    collectAuthors ? Object.entries(layout.revisionAuthorSlots ?? {}) : []
  );
  let nextAuthorSlot = 0;
  for (const slot of authorSlots.values()) nextAuthorSlot = Math.max(nextAuthorSlot, slot + 1);
  const addAuthor = (author: string) => {
    if (author !== '' && !authorSlots.has(author)) authorSlots.set(author, nextAuthorSlot++);
  };
  // Runs in a tracked row carry no revision of their own; the row's applies to all of them.
  // Only All Markup shows revision marks; the resolved views have no tracked rows to mark.
  const rowRevisions = new Map<BlockFragmentRecord, RowRevision>();
  // Every story's blocks: the root stories, then each text box story and group member story,
  // which hold tables, tracked rows, and tracked cells too.
  const forEachStoryBlocks = (visit: (blocks: readonly BlockFragmentRecord[]) => void): void => {
    forEachSemanticStory(layout, (root) => visit(root.host.fragments));
    forEachSemanticDrawing(layout, ({ drawing }) => {
      if (drawing.textboxStory) visit(drawing.textboxStory.fragments);
      for (const member of drawing.groupTextboxStories ?? []) visit(member.story.fragments);
    });
  };
  if (layout.displayMode === 'all-markup')
    forEachStoryBlocks((blocks) => indexRowRevisions(blocks, rowRevisions, () => work.tick()));
  // Match the visible document order before adding authors from resolved-away revisions.
  const pageGroups = new Map<number, Map<object, SemanticSpanVisit[]>>();
  forEachSemanticSpan(
    layout,
    (visit) => {
      work.tick();
      let lines = pageGroups.get(visit.page.index);
      if (!lines) {
        lines = new Map();
        pageGroups.set(visit.page.index, lines);
      }
      let group = lines.get(visit.line);
      if (!group) {
        group = [];
        lines.set(visit.line, group);
      }
      group.push(visit);
      // A synthetic span carries only the marker from an empty paragraph.
      if (!collectAuthors || !visit.line.spans.length) return;
      for (const revision of visit.span.revisions ?? []) addAuthor(revision.author);
      const markup = spanMarkup(visit, revisionMarkup, rowRevisions.get(visit.paragraph));
      if (markup) addAuthor(markup.author);
    },
    { spanlessMarkers: true }
  );
  const addCellAuthors = (blocks: readonly BlockFragmentRecord[]): void => {
    for (const block of blocks) {
      if (block.kind !== 'table') continue;
      for (const row of block.rows)
        for (const cell of row.cells) {
          if (cell.revisionShadingAuthor) addAuthor(cell.revisionShadingAuthor);
          addCellAuthors(cell.blocks);
        }
    }
  };
  if (collectAuthors) {
    forEachStoryBlocks(addCellAuthors);
    // Comment authors last: a comment takes its author's revision color.
    for (const artifact of layout.reviewArtifacts) {
      if (artifact.kind === 'tracked-change') addAuthor(artifact.author);
    }
    for (const artifact of layout.reviewArtifacts) {
      if (artifact.kind === 'comment') addAuthor(artifact.author);
    }
  }
  // Fontkit 3 only exports ES modules. Node.js 20.16 and 22.3 need import() in CommonJS.
  // Load it once per paint pass, before the synchronous glyph and subset work.
  const { create: openFont } = await import('fontkit');
  const text = new TextWriter(
    openFont,
    doc,
    session,
    work,
    layout.displayMode === 'all-markup',
    // Without viewer preferences, marks follow the defaults: one color per author.
    revisionMarkup,
    authorSlots,
    rowRevisions
  );
  const images = new ImageWriter(doc, session, work);
  // All Markup with comments shrinks each page beside a pane of comment balloons, so link
  // targets move with the page.
  const places = pane.markupPanePlacements(layout, includeComments);
  const names = destinations(doc, pages, layout, (pageIndex, x, y) => {
    const place = places?.[pageIndex];
    return place ? pane.sheetPoint(place, pageHeight(pages[pageIndex]!), x, y) : [x, y];
  });
  // Bottom to top: a `back` page border, then the header and footer as one layer under the
  // main document (their own behind-text drawings, text, and in-front drawings, in that
  // order), then the body's behind-text drawings, the body, and a `front` page border.
  // A header or footer drawing set in front of text is in front of the header text only;
  // it never covers body text or a body drawing.
  const backBorders = pages.map(() => new Commands(work));
  const furnitureBehind = pages.map(() => new Commands(work));
  const furniture = pages.map(() => new Commands(work));
  const behindStreams = pages.map(() => new Commands(work));
  const streams = pages.map(() => new Commands(work));
  const frontBorders = pages.map(() => new Commands(work));
  const isFurniture = (rootStory: string): boolean =>
    rootStory === 'header' || rootStory === 'footer';
  const textStream = (rootStory: string, page: number): Commands =>
    (isFurniture(rootStory) ? furniture : streams)[page]!;
  const behindStream = (rootStory: string, page: number): Commands =>
    (isFurniture(rootStory) ? furnitureBehind : behindStreams)[page]!;
  for (const record of layout.pages) {
    const out = streams[record.index]!;
    const simple = layout.reviewDisplayMode === 'simple-markup';
    // All Markup draws changed-line bars by default, as Simple Markup does.
    if (layout.displayMode === 'all-markup' || simple) {
      const bars = collectPageChangeBars(
        record,
        1,
        simple ? 'simple-markup' : 'all-markup',
        false,
        revisionMarkup,
        layout.facingPages
      );
      for (const bar of bars.runs) {
        const ink = markupColor(
          revisionMarkup.changedLines.color,
          authorSlots.get(bar.author ?? '') ?? 0,
          simple ? 'EA3425' : '000000'
        );
        out.push(
          `${color(ink)} rg ${n(bars.left)} ${n(pageHeight(pages[record.index]!) - bar.bottom)} ${simple ? '1.5' : '0.72'} ${n(bar.bottom - bar.top)} re f`
        );
      }
    }
    // Chrome flips y from the same gridded page height the text uses. `record.box.height` is
    // the ungridded layout value, and the two differ by up to half a device unit on A4.
    const height = pageHeight(pages[record.index]!);
    if (record.pageBorders) {
      const borderOut = (record.pageBorders.zOrder === 'front' ? frontBorders : backBorders)[
        record.index
      ]!;
      for (const border of record.pageBorders.strokes) {
        if (!FAITHFUL_RULES.has(border.edge.val) || border.edge.shadow)
          work.report(
            'page-border-style',
            `Unsupported page border: ${border.edge.val}`,
            record.index
          );
        borderOut.push(rule(border.box, border.edge.color, border.edge.val, 0, 0, height));
      }
    }
    for (const separator of record.columnSeparators ?? [])
      out.push(
        `0 0 0 rg ${rect(separator, record.contentBox.x - record.box.x, record.contentBox.y - record.box.y, height, true)} f`
      );
    for (const area of [record.footnotes, record.endnotes]) {
      if (area?.fallbackReason === 'note-continuation-notice-height-cap')
        work.report(
          area.fallbackReason,
          'Continuation notice exceeds the available page height',
          record.index
        );
      // The separator, then the separator of each later end-note run on the page.
      for (const sep of area ? [area.separator, ...(area.laterSeparators ?? [])] : []) {
        if (!sep || !(sep.ruleStyle || sep.synthetic)) continue;
        for (const offset of sep.ruleStyle === 'double' ? [0, 2] : [0])
          out.push(
            `${color(sep.ruleColor)} rg ${rect({ ...sep.box, y: sep.box.y + offset, height: sep.ruleStyle === 'double' ? 0.75 : sep.box.height }, -record.box.x, -record.box.y, height, true)} f`
          );
      }
    }
  }
  const drawings: SemanticDrawingVisit[] = [];
  for (const warning of layout.contentWarnings ?? [])
    if (warning.code === 'hyphenation-patterns-unavailable')
      work.report(
        `core-${warning.code}`,
        'Hyphenation patterns failed to load or did not load in time; those words stay whole',
        undefined,
        'approximation'
      );
    else work.report(`core-${warning.code}`, warning.code);
  forEachSemanticDrawing(layout, (visit) => {
    work.tick();
    drawings.push(visit);
  });
  forEachSemanticStory(layout, (root) => {
    textStream(root.story, root.page.index).push(
      ...decorations(
        root.host.fragments,
        root.origin.x - root.page.box.x,
        root.origin.y - root.page.box.y,
        pages[root.page.index]!,
        work,
        root.page.index,
        layout.displayMode === 'all-markup' ? revisionMarkup : undefined,
        authorSlots
      )
    );
  });
  drawings.sort(
    (a, b) =>
      (a.drawing.kind === 'anchoredDrawing' ? a.drawing.relativeHeight : 0) -
      (b.drawing.kind === 'anchoredDrawing' ? b.drawing.relativeHeight : 0)
  );
  // A textbox's text is painted WITH the textbox, at the textbox's place in the drawing
  // order, not in the story order the traversal hands it out in. Each owner collects its
  // spans, highlights and character borders here; `paintTextbox` clips and emits them when
  // the drawing is painted, over the fill and under whatever the document stacks on top.
  //
  // Keyed by page AND owner: a header or footer is laid out once per variant and attached to
  // every page that shows it, so one owner record recurs with a different page's text each
  // time, and a buffer per record alone would paint every page's text into every copy.
  const textboxBuffers = new Map<number, Map<object, Commands>>();
  // Text in a vertical cell is laid out upright and turned when painted, so it too is
  // collected, per page and cell, and emitted under `rotatedCellMatrix` after the loop.
  const rotatedCellOf = new Map<BlockFragmentRecord, TableCellFragmentRecord>();
  const positionedText = new Set<BlockFragmentRecord>();
  const indexCells = (
    blocks: readonly BlockFragmentRecord[],
    cell?: TableCellFragmentRecord,
    positioned = false
  ) => {
    for (const block of blocks) {
      work.tick();
      if (block.kind === 'paragraph') {
        if (cell) rotatedCellOf.set(block, cell);
        const frame = block.positionedFrame;
        if (positioned || (frame && !frame.dropCapLines)) positionedText.add(block);
        continue;
      }
      const inFloat = positioned || (block.nestingDepth === 0 && !!block.positioned);
      for (const row of block.rows)
        for (const inner of row.cells)
          indexCells(inner.blocks, cell ?? (inner.textDirection ? inner : undefined), inFloat);
    }
  };
  forEachStoryBlocks(indexCells);
  const rotatedBuffers = new Map<
    string,
    {
      cell: TableCellFragmentRecord;
      x: number;
      y: number;
      page: number;
      /** Root story of the cell, which picks the page layer its ink joins. */
      rootStory: string;
      commands: Commands;
      /** Behind-text drawings of the cell, turned with it but painted under the page's text. */
      behind: Commands;
      /**
       * The text box or group member buffer the turned cell joins, so that box's own turn
       * and clips apply over the cell's. Absent for a cell outside a text box story.
       */
      member?: Commands;
    }
  >();
  const textboxBuffer = (page: number, key: object): Commands => {
    let owners = textboxBuffers.get(page);
    if (!owners) {
      owners = new Map();
      textboxBuffers.set(page, owners);
    }
    let buffer = owners.get(key);
    if (!buffer) {
      buffer = new Commands(work);
      owners.set(key, buffer);
    }
    return buffer;
  };
  const outFor = (
    visit: Pick<SemanticSpanVisit, 'story' | 'rootStory' | 'textboxOwner' | 'page'> & {
      readonly paragraph?: SemanticSpanVisit['paragraph'] | null;
      readonly storyOrigin?: SemanticSpanVisit['storyOrigin'];
    }
  ): Commands => {
    const cell = visit.paragraph && rotatedCellOf.get(visit.paragraph);
    if (cell && visit.storyOrigin) {
      const key = `${visit.page.index}:${cell.id}`;
      let entry = rotatedBuffers.get(key);
      if (!entry) {
        entry = {
          cell,
          x: visit.storyOrigin.x - visit.page.box.x,
          y: visit.storyOrigin.y - visit.page.box.y,
          page: visit.page.index,
          rootStory: visit.rootStory,
          commands: new Commands(work),
          behind: new Commands(work),
        };
        // A cell inside a text box turns inside that box's (or group member's) clip.
        if (visit.story === 'textbox' && visit.textboxOwner) {
          const owner = visit.textboxOwner;
          const key = groupMemberStoryOf(owner, visit.paragraph) ?? owner;
          entry.member = textboxBuffer(visit.page.index, key);
        }
        rotatedBuffers.set(key, entry);
      }
      return entry.commands;
    }
    if (visit.story !== 'textbox' || !visit.textboxOwner)
      return textStream(visit.rootStory, visit.page.index);
    // A group member's text keys on its member story, so each member clips on its own.
    const key = groupMemberStoryOf(visit.textboxOwner, visit.paragraph) ?? visit.textboxOwner;
    return textboxBuffer(visit.page.index, key);
  };
  // PDF extractors expect glyphs in visual order within each physical line. Each painted
  // span keeps its logical Unicode in its own ActualText region.
  //
  // Per span, not per line: extractors give ActualText characters to the region's glyphs in
  // order. A character without a painted glyph (a break or hidden text) in a
  // line-wide region moved every later character of the line onto the next glyph.
  //
  // Not for a line with right-to-left text. MuPDF and Poppler lay ActualText characters out
  // over the glyphs as if they were visual and reverse them, so a logical Arabic or Hebrew
  // line extracted scrambled or backwards. Without it they read each glyph's own ToUnicode
  // in visual order and reorder the line themselves (ISO 32000-1 §9.10.3, §14.9.4).
  // Repeated w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) can share the
  // UTF-16 encoding. Always use the logical text after composition and projection.
  const actualText = new Map<string, string>();
  function encodedText(logical: string): string {
    if (logical.length > 64) return unicodeHex(logical);
    let known = actualText.get(logical);
    if (known === undefined) {
      if (actualText.size >= 4096) actualText.clear();
      actualText.set(logical, (known = unicodeHex(logical)));
    }
    return known;
  }
  let logicalText = false;
  /** Painted operators, with their logical text when the line keeps it. */
  const withActualText = (painted: string, logical: string, absorbed = false): string =>
    // PDFium drops surrogate pairs from ActualText. For supplementary w:t
    // characters (CT_Text, ECMA-376 Part 1 §17.3.3.31), use ToUnicode directly.
    logicalText && painted && (logical || absorbed) && !/[\u{10000}-\u{10ffff}]/u.test(logical)
      ? `/Span << /ActualText <FEFF${encodedText(logical)}> >> BDC\n${painted}\nEMC`
      : painted;
  const markersByPage = new Map<number, Set<object>>();
  // Paint w:t (CT_Text, ECMA-376 Part 1 §17.3.3.31) in line order. Only the
  // current line needs the sound mark mapping. Keep its first visit for borders.
  let count = 0;
  for (const lines of pageGroups.values()) {
    const groups = lines.values();
    for (const group of positionedText.size ? pageTextOrder(groups, positionedText) : groups) {
      if (group.length > 1) group.sort((a, b) => a.absoluteBox.x - b.absoluteBox.x);
      logicalText = !group.some((v) => (v.span.style.shaping?.level ?? 0) % 2 === 1);
      const composed =
        logicalText && group.some((visit) => /[\u3099\u309a]/u.test(visit.span.text))
          ? composeSoundMarks(
              group.map((visit) =>
                composeJoinedPairs(
                  spanLogicalText(visit),
                  text.session.shapeLaidOutText(visit.span)?.run
                )
              ),
              (index) => group[index]!.span.box.width <= 0.001
            )
          : undefined;
      let lineOut: string[] | undefined;
      for (let index = 0; index < group.length; index++) {
        if (count++ % 128 === 0) await work.yield();
        const visit = group[index]!,
          page = pages[visit.page.index]!,
          out = outFor(visit);
        if (index === 0) lineOut = out;
        let markers = markersByPage.get(visit.page.index);
        if (!markers) {
          markers = new Set();
          markersByPage.set(visit.page.index, markers);
        }
        const marker = visit.paragraph.marker;
        if (marker && !markers.has(visit.paragraph)) {
          markers.add(visit.paragraph);
          // A picture bullet replaces the marker glyph. Anything undrawable — missing, external,
          // still decoding, refused, or a format this writer cannot embed — answers '' and the
          // level's `w:lvlText` is painted instead, which is the standard fall back.
          const picture = marker.picture
            ? await images.paintListMarkerPicture(
                marker.picture,
                {
                  ...marker.picture.box,
                  x: marker.picture.box.x + visit.storyOrigin.x - visit.page.box.x,
                  y: marker.picture.box.y + visit.storyOrigin.y - visit.page.box.y,
                },
                page,
                visit.page.index
              )
            : '';
          if (picture) out.push(picture);
          else
            // A right-to-left marker comes as visual pieces, one per direction run. A marker that
            // mixes scripts comes as one piece per script, each shaped with its own script. A
            // changed number comes as one or more pieces per side.
            for (const [index, piece] of (marker.pieces ?? [markerPiece(marker)]).entries()) {
              const glyphs = text.paint(
                {
                  ...visit,
                  span: {
                    ...visit.span,
                    text: piece.text,
                    style: piece.style,
                    box: piece.box,
                    link: undefined,
                    // A changed number strikes one side and underlines the other.
                    revisions: piece.change
                      ? markerSideRevisions(visit, piece.change)
                      : markerRevisions(visit),
                  },
                  // The piece before the gap: the whole number, or a changed number's last.
                  absoluteBox: markerMarkBox(
                    visit,
                    piece.box,
                    !marker.pieces ||
                      (piece.change !== undefined && index === marker.pieces.length - 1)
                  ),
                },
                page,
                true
              );
              // ECMA-376 Part 1 §17.9.28 w:suff (CT_LevelSuffix) follows the whole
              // w:lvlText (CT_LevelText, §17.9.11). Only its laid-out gap needs
              // a space. A zero-width character can join the marker to the item.
              const end = visit.storyOrigin.x + marker.box.x + marker.box.width;
              const blank =
                logicalText &&
                glyphs &&
                index + 1 === (marker.pieces?.length ?? 1) &&
                !/\s$/u.test(piece.text) &&
                /^\S/u.test(visit.span.text)
                  ? separatorGlyph(text, page, visit, end, visit.absoluteBox.x - end)
                  : '';
              out.push(
                withActualText(
                  blank ? `${glyphs}\n${blank}` : glyphs,
                  markerLogicalText(piece.text, piece.style.fontFamily, Boolean(blank))
                )
              );
            }
        }
        const markup =
          layout.displayMode === 'all-markup'
            ? spanMarkup(visit, revisionMarkup, rowRevisions.get(visit.paragraph))
            : null;
        const markupFill =
          markup && markup.background !== 'none'
            ? markupBackground(markup.background, authorSlots.get(markup.author) ?? 0)
            : undefined;
        const fill =
          markupFill ?? HIGHLIGHTS[visit.span.style.highlight ?? ''] ?? visit.span.style.shading;
        if (fill) {
          // The band runs on across the gap the span owns, as screen paint draws it.
          const band = markupFill ? text.bandBox(visit) : text.characterFillBox(visit);
          // A highlight or shading stops at the line's last visible character: the spaces that
          // end the line carry none (`lineEndBlankWidth`).
          const blank = text.lineEndBlank(visit);
          const ownedGap = ownedFillGapAfter(visit);
          const gap = blank > 0 ? -Math.max(blank, -Math.min(0, ownedGap)) : ownedGap;
          const right = band.x + band.width + gap;
          // Both ends on the grid, so the fills of two abutting spans share one edge. Rounding the
          // left edge and flooring the width apart left a hairline between them. A fill narrower
          // than one grid step keeps the one step it always drew.
          const widened = widenToGridEdge(band, -visit.page.box.x, right);
          const owned = widened !== band ? widened : { ...band, width: right - band.x };
          if (owned.width > 0.001)
            out.push(
              `${color(fill)} rg ${rect(owned, -visit.page.box.x, -visit.page.box.y, pageHeight(page), true)} f`
            );
        }
        const clipping = visit.paragraph.clipToBox;
        if (clipping)
          out.push(
            `q ${rect(visit.paragraph.box, visit.storyOrigin.x - visit.page.box.x, visit.storyOrigin.y - visit.page.box.y, pageHeight(page))} W n`
          );
        const painted = visit.span.equation
          ? paintEquation(visit, page, text, work)
          : text.paint(visit, page, false, undefined, out);
        out.push(
          !logicalText || !painted || text.incomplete.has(visit.span)
            ? painted
            : withActualText(
                painted,
                composed?.texts[index] ?? spanLogicalText(visit),
                composed?.absorbed.has(index)
              )
        );
        if (clipping) out.push('Q');
        else if (logicalText && painted && group.length === 1) {
          const gap = cellLabelGap(visit);
          if (gap)
            out.push(
              separatorGlyph(text, page, visit, visit.absoluteBox.x + visit.absoluteBox.width, gap)
            );
        }
        linkAnnotation(doc, page, visit, names);
      }
      const outlines = text.takeOutlines();
      if (outlines && lineOut) lineOut.push(outlines);
      group.length = 1;
    }
  }
  // Draw grouped character borders after highlights, which may otherwise cover an
  // earlier run's edge. Geometry and grouping are shared with the screen painter.
  for (const lines of pageGroups.values()) {
    for (const group of lines.values()) {
      const visit = group[0]!;
      const strokes = runBorderStrokesForLine(visit.line);
      if (strokes.length === 0) continue;
      work.tick();
      const out = outFor(visit);
      const height = pageHeight(pages[visit.page.index]!);
      const x = visit.storyOrigin.x - visit.page.box.x;
      const y = visit.storyOrigin.y - visit.page.box.y;
      if (visit.paragraph.clipToBox) out.push(`q ${rect(visit.paragraph.box, x, y, height)} W n`);
      for (const { box, edge } of strokes) {
        if (edge.shadow || !FAITHFUL_RULES.has(edge.val))
          work.report(
            'run-border-style',
            `Unsupported character border: ${edge.val}${edge.shadow ? ' with shadow' : ''}`,
            visit.page.index
          );
        out.push(rule(box, edge.color, edge.val, x, y, height));
      }
      if (visit.paragraph.clipToBox) out.push('Q');
    }
  }
  pageGroups.clear();
  // A group's text box members: the group's own picture and shapes, then each member's
  // decorations and text, clipped to that member's content box and turned with the member,
  // all inside the group's paint bounds — the same boxes the screen painter clips to.
  const paintGroupText = async (visit: SemanticDrawingVisit, page: PDFPage): Promise<string> => {
    const d = visit.drawing;
    const base = d.groupPicture || d.vectorShape ? await images.paint(visit, page) : '';
    const bounds = visit.absolutePaintBounds;
    if (d.accessibility.hidden || bounds.width <= 0 || bounds.height <= 0) return base;
    const height = pageHeight(page);
    const buffers = textboxBuffers.get(visit.page.index);
    const body: string[] = [];
    for (const member of d.groupTextboxStories ?? []) {
      const story = member.story;
      if (story.fallbackReason === 'textbox-height-clip') {
        work.report(
          'textbox-clip',
          'Textbox content taller than its box is clipped',
          visit.page.index,
          'information'
        );
      } else if (story.fallbackReason) {
        work.report(
          'textbox',
          `Textbox story not laid out: ${story.fallbackReason}`,
          visit.page.index
        );
        continue;
      }
      const x = visit.drawingOrigin.x + member.box.x - visit.page.box.x;
      const y = visit.drawingOrigin.y + member.box.y - visit.page.box.y;
      const text = [
        ...decorations(
          story.fragments,
          x + story.contentOffset.x,
          y + story.contentOffset.y,
          page,
          work,
          visit.page.index,
          layout.displayMode === 'all-markup' ? revisionMarkup : undefined,
          authorSlots
        ),
        ...(buffers?.get(story) ?? []),
      ];
      if (text.length > 0) body.push(...openMemberClip(member, x, y, height), ...text, 'Q');
    }
    // As on screen: turned text, overflowing text, or text whose turned members or groups paint
    // past the frame goes past the group bounds, inside each member's own clip.
    const open =
      d.vectorShape?.overflowVisible === true ||
      (d.groupTextboxStories ?? []).some(
        (member) => member.story.overflowVisible || member.rotationDegrees !== 0
      );
    let unclipped = open ? body.splice(0) : [];
    // A region that cut the drawing, such as a table cell, still cuts the text on that side.
    const regionBox = unclipped.length > 0 ? regionCutClipBox(d, bounds, visit.page.box) : null;
    if (regionBox) {
      const region = rect(regionBox, -visit.page.box.x, -visit.page.box.y, height);
      unclipped = [`q ${region} W n`, ...unclipped, 'Q'];
    }
    // Ink the walk could not tie to one member stays inside the group's bounds.
    body.push(...(buffers?.get(d) ?? []));
    if (body.length === 0 && unclipped.length === 0) return base;
    const clip = rect(bounds, -visit.page.box.x, -visit.page.box.y, height);
    const clipped = body.length > 0 ? [`q ${clip} W n`, ...body, 'Q'] : [];
    return [base, ...unclipped, ...clipped].filter(Boolean).join('\n');
  };
  const paintDrawing = async (visit: SemanticDrawingVisit): Promise<string> => {
    const page = pages[visit.page.index]!;
    const d = visit.drawing;
    if (d.groupTextboxStories) return paintGroupText(visit, page);
    if (!d.textboxStory) return images.paint(visit, page);
    const story = d.textboxStory;
    const origin = {
      x: visit.drawingOrigin.x + story.contentOffset.x - visit.page.box.x,
      y: visit.drawingOrigin.y + story.contentOffset.y - visit.page.box.y,
    };
    return images.paintTextbox(visit, page, [
      ...decorations(
        story.fragments,
        origin.x,
        origin.y,
        page,
        work,
        visit.page.index,
        layout.displayMode === 'all-markup' ? revisionMarkup : undefined,
        authorSlots
      ),
      ...(textboxBuffers.get(visit.page.index)?.get(d) ?? []),
    ]);
  };
  // Drawings INSIDE a textbox story join their owner's buffer first, so an owner painted
  // later carries them: behind its text at the front of the buffer, in front of it at the
  // end. Deepest first, so a nested textbox is composed before the textbox that holds it.
  const nested = drawings
    .filter((visit) => visit.story === 'textbox' && visit.textboxOwner)
    .sort((a, b) => b.textboxDepth - a.textboxDepth);
  for (const visit of nested) {
    const commands = await paintDrawing(visit);
    if (!commands) continue;
    const buffer = outFor(visit);
    if (visit.paintLayer === 'behind-text') buffer.unshift(commands);
    else buffer.push(commands);
  }
  // A turned cell inside a text box story joins its box's buffer before the box paints, so
  // the box's (or group member's) turn and clips enclose the cell's own turn.
  for (const [key, entry] of rotatedBuffers) {
    if (!entry.member) continue;
    const matrix = rotatedCellMatrix(entry.cell, entry.x, entry.y, pageHeight(pages[entry.page]!));
    if (entry.behind.length) entry.member.unshift('q', matrix, ...entry.behind, 'Q');
    if (entry.commands.length) entry.member.push('q', matrix, ...entry.commands, 'Q');
    rotatedBuffers.delete(key);
  }
  // Behind-text drawings belong below the owner's text and decoration. A drawing laid out
  // inside a vertical cell sits in that cell's upright plane, so it joins the cell's buffer
  // and turns with the text; painted at its published origin it would land beside the cell.
  for (const visit of drawings) {
    if (visit.story === 'textbox' && visit.textboxOwner) continue;
    const commands = await paintDrawing(visit);
    if (visit.paragraph && rotatedCellOf.has(visit.paragraph)) {
      const cell = rotatedCellOf.get(visit.paragraph)!;
      outFor(visit);
      const entry = rotatedBuffers.get(`${visit.page.index}:${cell.id}`)!;
      (visit.paintLayer === 'behind-text' ? entry.behind : entry.commands).push(commands);
      continue;
    }
    (visit.paintLayer === 'behind-text'
      ? behindStream(visit.rootStory, visit.page.index)
      : textStream(visit.rootStory, visit.page.index)
    ).push(commands);
  }
  // Each rotated cell's ink turns as one: behind-text drawings under the page's text, the
  // text and in-front drawings over it, both under the same matrix.
  for (const { cell, x, y, page, rootStory, commands, behind } of rotatedBuffers.values()) {
    const matrix = rotatedCellMatrix(cell, x, y, pageHeight(pages[page]!));
    if (behind.length) behindStream(rootStory, page).push('q', matrix, ...behind, 'Q');
    if (commands.length) textStream(rootStory, page).push('q', matrix, ...commands, 'Q');
  }
  // `w:zOrder="front"` puts the page frame over EVERYTHING on the page, in-front drawings
  // included, so it goes into the stream after them, not before.
  for (let i = 0; i < streams.length; i++) streams[i]!.push(...frontBorders[i]!);
  const fonts = places && (await pane.embedBalloonFonts(doc));
  // Reserve PDF references in page order, regardless of compression completion order.
  const width = pageCompressionConcurrency(pages.length);
  const maxInputPerWorker = (4 * 1024 * 1024) / width;
  let nextPage = 0;
  let stopped = false;
  const compressNext = async (): Promise<void> => {
    try {
      while (!stopped && nextPage < pages.length) {
        const i = nextPage++;
        const page = pages[i]!;
        work.check();
        const place = places?.[i];
        const sheet = place && pane.paintMarkupPane(layout, i, place, fonts!, work, authorSlots);
        const ranges = place
          ? pane.commentRangeCommands(layout, i, pageHeight(pages[i]!), authorSlots)
          : [];
        if (ranges.length) {
          streams[i]!.push(...ranges);
          pane.addRangeBlend(pages[i]!);
        }
        const layers = [backBorders, furnitureBehind, furniture, behindStreams, streams];
        const body = layers.map((layer) => layer[i]!.join('\n')).join('\n');
        for (const layer of layers) layer[i]!.length = 0;
        const contents = place
          ? `q ${pane.markupPaneMatrix(place, pageHeight(page))}\n${sheet!.under}\n${body}\n${sheet!.shapes.join('\n')}\nQ`
          : body;
        const ref = doc.context.nextRef();
        page.node.addContentStream(ref);
        sheet?.paintText(page);
        const stream =
          // Keep the worker pool input under 4 MiB per conversion.
          pages.length < 4 || contents.length > maxInputPerWorker
            ? flateStream(doc.context, contents)
            : await compressPage(doc.context, contents);
        doc.context.assign(ref, stream);
      }
    } catch (error) {
      stopped = true;
      throw error;
    }
  };
  // All started zlib calls must finish before the owning session can be disposed.
  const compressed = await Promise.allSettled(Array.from({ length: width }, compressNext));
  for (const result of compressed) if (result.status === 'rejected') throw result.reason;
  const subsetTags = new Set<string>();
  for (const face of text.faces.values()) await face.finish(work, subsetTags);
  if (includeComments) comments(doc, pages, layout, work);
  const shown = places && pane.commentsWithBalloons(layout, authorSlots);
  places?.forEach((place, i) => pane.placeOnSheet(pages[i]!, place, shown!));
}
